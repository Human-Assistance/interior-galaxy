import 'dotenv/config';
import { randomUUID, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const app = express();
app.set('trust proxy', 1); // Render runs behind a trusted reverse proxy
const port = Number(process.env.PORT || 4000);
const jwtSecret = process.env.JWT_SECRET || '';
if (process.env.NODE_ENV === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}
if (!jwtSecret) console.warn('WARNING: Set JWT_SECRET in backend/.env before using admin login.');

app.use(helmet());
const allowedOrigins=[...new Set([...(process.env.CORS_ORIGIN||'http://localhost:5500').split(',').map(s=>s.trim()),'https://human-assistance.github.io'])];
app.use(cors({ origin: (origin,callback) => !origin || allowedOrigins.includes(origin) ? callback(null,true) : callback(new Error('Origin not allowed by CORS')) }));
app.use(express.json({ limit: '15mb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false, skip: req => req.path === '/health' || req.path === '/ready' }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use('/api/session/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));
app.use('/api/track-request', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// In Vercel, initialise the admin account once per serverless instance before
// handling requests. Keep Render/local startup bootstrap below unchanged.
let vercelAdminBootstrapPromise;
if (process.env.VERCEL) {
  app.use((req, res, next) => {
    vercelAdminBootstrapPromise ||= bootstrapAdmin();
    vercelAdminBootstrapPromise.then(() => next()).catch(next);
  });
}
const idSchema = z.string().min(1);
const customerAuth = (req,res,next) => { const token=req.headers.authorization?.startsWith('Bearer ')?req.headers.authorization.slice(7):null; if(!token)return res.status(401).json({error:'Please sign in to continue'}); try { const payload=jwt.verify(token,jwtSecret); if(payload.role!=='customer')throw new Error('Invalid role'); req.customer=payload; next(); } catch { return res.status(401).json({error:'Your session expired. Please sign in again.'}); } };
const auth = (req, res, next) => {
  const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try { const payload=jwt.verify(token,jwtSecret); if(payload.role==='customer')throw new Error('Customer token cannot access admin'); req.admin=payload; next(); }
  catch { return res.status(401).json({ error: 'Invalid or expired session' }); }
};

// Protect every admin API route centrally; individual handlers must not be public.
app.use('/api/admin', auth);

// Google Drive OAuth: refresh tokens are encrypted at rest with AES-256-GCM.
const googleDriveRedirectUri = process.env.GOOGLE_REDIRECT_URI || 'https://interior-galaxy-api.onrender.com/api/auth/google-drive/callback';
const googleDriveScopes = 'https://www.googleapis.com/auth/drive.file';
const googleDriveEncryptionKey = () => {
  const value = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || '';
  if (!/^[a-f0-9]{64}$/i.test(value)) throw new Error('GOOGLE_TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters');
  return Buffer.from(value, 'hex');
};
const encryptGoogleToken = value => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', googleDriveEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { encryptedRefreshToken: encrypted.toString('base64'), tokenIv: iv.toString('base64'), tokenAuthTag: cipher.getAuthTag().toString('base64') };
};
const decryptGoogleToken = record => {
  const decipher = createDecipheriv('aes-256-gcm', googleDriveEncryptionKey(), Buffer.from(record.tokenIv, 'base64'));
  decipher.setAuthTag(Buffer.from(record.tokenAuthTag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(record.encryptedRefreshToken, 'base64')), decipher.final()]).toString('utf8');
};
const getGoogleDriveAccessToken = async adminId => {
  const connection = await prisma.googleDriveConnection.findUnique({where:{adminId}});
  if (!connection) {
    const error = new Error('Connect Google Drive before uploading a catalogue.');
    error.status = 409;
    throw error;
  }
  const refreshToken = decryptGoogleToken(connection);
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID||'',client_secret:process.env.GOOGLE_CLIENT_SECRET||'',refresh_token:refreshToken,grant_type:'refresh_token'})
  });
  const tokens = await response.json().catch(()=>({}));
  if (!response.ok || !tokens.access_token) {
    const error = new Error('Google Drive authorization expired or could not be refreshed. Reconnect Google Drive and try again.');
    error.status = 502;
    throw error;
  }
  if (tokens.refresh_token) {
    const encrypted = encryptGoogleToken(tokens.refresh_token);
    await prisma.googleDriveConnection.update({where:{adminId},data:encrypted});
  }
  return tokens.access_token;
};
const catalogueUploadSchema = z.object({
  catalogueId:z.string().min(1).optional(),
  title:z.string().trim().min(2).max(160),
  category:z.string().trim().min(2).max(80),
  fileName:z.string().trim().min(1).max(180),
  mimeType:z.enum(['application/pdf','image/jpeg','image/png','image/webp']),
  dataBase64:z.string().min(1).max(14_000_000)
});
const validateCatalogueFile = (buffer,mimeType) => {
  if (!buffer.length || buffer.length > 10 * 1024 * 1024) return false;
  if (mimeType === 'application/pdf') return buffer.subarray(0,5).toString('ascii') === '%PDF-';
  if (mimeType === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mimeType === 'image/png') return buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mimeType === 'image/webp') return buffer.subarray(0,4).toString('ascii') === 'RIFF' && buffer.subarray(8,12).toString('ascii') === 'WEBP';
  return false;
};

app.get('/api/admin/google-drive/connect', asyncRoute(async (req,res) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return res.status(503).json({error:'Google OAuth credentials are not configured on the server'});
  try { googleDriveEncryptionKey(); } catch (error) { return res.status(503).json({error:error.message}); }
  const admin = await prisma.admin.findUnique({where:{id:req.admin.sub},select:{id:true}});
  if (!admin) return res.status(401).json({error:'Admin account not found'});
  const state = jwt.sign({purpose:'google-drive-connect',sub:admin.id},jwtSecret,{expiresIn:'10m'});
  const params = new URLSearchParams({client_id:process.env.GOOGLE_CLIENT_ID,redirect_uri:googleDriveRedirectUri,response_type:'code',scope:googleDriveScopes,access_type:'offline',prompt:'consent',include_granted_scopes:'true',state});
  res.json({authorizationUrl:'https://accounts.google.com/o/oauth2/v2/auth?'+params.toString()});
}));
app.get('/api/admin/google-drive/status', asyncRoute(async (req,res) => {
  const connection = await prisma.googleDriveConnection.findUnique({where:{adminId:req.admin.sub},select:{id:true,scope:true,createdAt:true,updatedAt:true}});
  res.json({connected:!!connection,connection:connection?{scope:connection.scope,connectedAt:connection.createdAt,updatedAt:connection.updatedAt}:null});
}));
app.get('/api/auth/google-drive/callback', asyncRoute(async (req,res) => {
  const adminUrl = process.env.ADMIN_APP_URL || 'https://human-assistance.github.io/interior-galaxy/admin/';
  const fail = reason => res.redirect(adminUrl+'?googleDrive=error&reason='+encodeURIComponent(reason));
  if (req.query.error) return fail('Google authorization was cancelled or denied');
  const code=String(req.query.code||''), state=String(req.query.state||'');
  if (!code || !state) return fail('Missing authorization code or state');
  let payload;
  try { payload=jwt.verify(state,jwtSecret); } catch { return fail('Authorization expired. Please try connecting again.'); }
  if (payload.purpose!=='google-drive-connect' || !payload.sub) return fail('Invalid authorization state');
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return fail('Google OAuth is not configured on the server');
  try {
    const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code,client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET,redirect_uri:googleDriveRedirectUri,grant_type:'authorization_code'})});
    const tokens=await tokenResponse.json().catch(()=>({}));
    if (!tokenResponse.ok) return fail('Google token exchange failed. Check OAuth client and redirect URI.');
    const existing=await prisma.googleDriveConnection.findUnique({where:{adminId:payload.sub}});
    if (!tokens.refresh_token && !existing) return fail('Google did not return a refresh token. Revoke the app access in your Google Account and connect again.');
    const encrypted=tokens.refresh_token?encryptGoogleToken(tokens.refresh_token):null;
    const data={scope:tokens.scope||googleDriveScopes,...(encrypted||{})};
    await prisma.googleDriveConnection.upsert({where:{adminId:payload.sub},create:{adminId:payload.sub,...data},update:data});
    return res.redirect(adminUrl+'?googleDrive=connected');
  } catch (error) {
    console.error('Google Drive OAuth callback failed:',error?.message||'unknown error');
    return fail('Could not securely save the Google Drive connection');
  }
}));

const messageSchema=z.object({body:z.string().max(3000).default(''),fileName:z.string().max(180).default(''),fileDataUrl:z.string().max(6500000).default(''),mimeType:z.string().max(120).default('')}).refine(v=>v.body.trim()||v.fileDataUrl,{message:'A message or file is required'}).refine(v=>!v.fileDataUrl||/^data:(application\/pdf|image\/(jpeg|png|webp));base64,/.test(v.fileDataUrl),{message:'Only PDF, JPG, PNG or WebP files are supported'});
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1).max(200) });
const productSchema = z.object({
  productCode:z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9_-]+$/,'Use letters, numbers, hyphens or underscores').optional().or(z.literal('')),
  isComingSoon:z.boolean().optional(),
  name:z.string().trim().min(2).max(120), description:z.string().max(4000).optional(),
  category:z.string().max(80).optional(), pricePaise:z.number().int().nonnegative(),
  imageUrl:z.string().max(2000).refine(v=>!v||v.startsWith('http://')||v.startsWith('https://'),'Image must be an HTTP URL').optional().or(z.literal('')), stock:z.number().int().nonnegative().optional(),
  active:z.boolean().optional()
});
const enquirySchema = z.object({
  name:z.string().trim().min(2).max(120), email:z.string().email(), phone:z.string().max(30).optional(),
  service:z.string().trim().min(2).max(100), message:z.string().trim().min(5).max(5000)
});
const projectImageSchema=z.string().max(450_000).refine(v=>/^data:image\/(jpeg|png|webp);base64,/i.test(v)||/^https?:\/\//i.test(v)||/^pdf:https?:\/\//i.test(v),'Use a public image or PDF link, or upload a JPG, PNG or WebP image');
const projectSchema = z.object({
  title:z.string().trim().min(2).max(160), clientName:z.string().max(120).optional(),
  description:z.string().max(5000).optional(), service:z.string().max(100).optional(), spaceType:z.string().max(80).optional(),
  status:z.enum(['LEAD','PLANNING','IN_PROGRESS','ON_HOLD','COMPLETED','CANCELLED']).optional(),
  budgetPaise:z.number().int().nonnegative().nullable().optional(),
  imageUrl:z.string().max(450_000).optional().or(z.literal('')),
  imageUrls:z.array(projectImageSchema).min(1).max(10).optional()
});
const normalizeProductImageUrl=value=>{if(typeof value!=='string')return '';try{const u=new URL(value);if(u.hostname==='drive.google.com'||u.hostname.endsWith('.drive.google.com')){const id=u.pathname.match(/\/file\/d\/([^/]+)/)?.[1]||u.pathname.match(/\/d\/([^/]+)/)?.[1]||u.searchParams.get('id');if(id)return 'https://drive.google.com/thumbnail?id='+encodeURIComponent(id)+'&sz=w1000'}}catch{}return value};
const normalizeProjectImageUrl=value=>{if(typeof value!=='string')return '';try{const u=new URL(value);if(u.hostname==='drive.google.com'||u.hostname.endsWith('.drive.google.com')){const id=u.pathname.match(/\/file\/d\/([^/]+)/)?.[1]||u.pathname.match(/\/d\/([^/]+)/)?.[1]||u.searchParams.get('id');if(id)return 'https://drive.google.com/thumbnail?id='+encodeURIComponent(id)+'&sz=w1000'}}catch{}return value};
const projectImagesFromRecord=value=>{if(!value)return [];let list=[value];if(typeof value==='string'&&value.startsWith('[')){try{const parsed=JSON.parse(value);if(Array.isArray(parsed))list=parsed.filter(v=>typeof v==='string')}catch{}}return list.map(normalizeProjectImageUrl).filter(Boolean)};
const projectForApi=project=>({...project,imageUrls:projectImagesFromRecord(project.imageUrl),imageUrl:projectImagesFromRecord(project.imageUrl)[0]||''});
const projectForDatabase=data=>{const {imageUrls,...rest}=data;if(Array.isArray(imageUrls))rest.imageUrl=JSON.stringify(imageUrls);return rest};
const catalogueSchema = z.object({
  title:z.string().trim().min(2).max(160), category:z.string().trim().min(2).max(80),
  description:z.string().max(2000).optional(), driveUrl:z.string().url().max(2000).refine(v=>{try{return ['drive.google.com','docs.google.com'].includes(new URL(v).hostname)}catch{return false}},'Use a Google Drive share link').nullable().optional(),
  coverImageUrl:z.string().url().max(2000).optional().or(z.literal('')), active:z.boolean().optional()
});

app.get('/api/announcements',asyncRoute(async(_req,res)=>{const item=await prisma.websiteAnnouncement.findUnique({where:{id:'main'}});res.json({announcement:item?(item.enabled?item:null):{id:'main',enabled:true,type:'NOTICE',message:'Welcome to Interior Galaxy — discover our latest collections and offers.',linkText:'Explore products',linkUrl:'/products.html',imageUrl:'',imageAlt:''}});}));

app.get('/api/health', (_req,res) => res.json({ ok:true, service:'interior-galaxy-api', uptimeSeconds:Math.floor(process.uptime()), timestamp:new Date().toISOString() }));
app.get('/api/ready', asyncRoute(async (_req,res) => { await prisma.$queryRaw`SELECT 1`; res.json({ ok:true, ready:true, database:'connected', timestamp:new Date().toISOString() }); }));
app.get('/api/public/drive-folder-images',rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{
  const folderId=String(req.query.folderId||'').trim();
  if(!/^[A-Za-z0-9_-]{10,200}$/.test(folderId))return res.status(400).json({error:'Enter a valid Google Drive folder link.'});
  const apiKey=process.env.GOOGLE_DRIVE_API_KEY;
  if(!apiKey)return res.status(503).json({error:'Google Drive folder import is not configured. Add GOOGLE_DRIVE_API_KEY to the backend environment.'});
  const files=[];let pageToken='';
  do{
    const params=new URLSearchParams({q:"'"+folderId+"' in parents and trashed = false",key:apiKey,pageSize:'100',orderBy:'name',supportsAllDrives:'true',includeItemsFromAllDrives:'true',fields:'nextPageToken,files(id,name,mimeType)'});
    if(pageToken)params.set('pageToken',pageToken);
    const response=await fetch('https://www.googleapis.com/drive/v3/files?'+params.toString());
    const data=await response.json().catch(()=>({}));
    if(!response.ok)return res.status(response.status===403?403:502).json({error:data?.error?.message||'Google Drive could not read this folder. Check folder sharing and API key.'});
    for(const file of (data.files||[]))if(String(file.mimeType||'').startsWith('image/')&&file.id)files.push({id:file.id,name:file.name||'Project image',url:'https://drive.google.com/thumbnail?id='+encodeURIComponent(file.id)+'&sz=w1000'});
    pageToken=data.nextPageToken||'';
  }while(pageToken&&files.length<100);
  res.json({files:files.slice(0,10)});
}));
app.post('/api/session/login', asyncRoute(async (req,res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error:'Enter a valid email and password' });
  const email = parsed.data.email.toLowerCase();
  const admin = await prisma.admin.findUnique({ where:{ email } });
  if (admin && await bcrypt.compare(parsed.data.password, admin.passwordHash)) {
    const token = jwt.sign({ sub:admin.id, email:admin.email, name:admin.name }, jwtSecret, { expiresIn:process.env.JWT_EXPIRES_IN || '8h' });
    return res.json({ role:'admin', token, admin:{ id:admin.id, name:admin.name, email:admin.email } });
  }
  const customer = await prisma.customer.findUnique({ where:{ email } });
  if (customer && await bcrypt.compare(parsed.data.password, customer.passwordHash)) {
    return res.json({ role:'customer', token:customerToken(customer), customer:customerSafe(customer) });
  }
  return res.status(401).json({ error:'Email or password is incorrect' });
}));
app.post('/api/auth/login', asyncRoute(async (req,res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error:'Enter a valid email and password' });
  const admin = await prisma.admin.findUnique({ where:{ email:parsed.data.email.toLowerCase() } });
  if (!admin || !(await bcrypt.compare(parsed.data.password, admin.passwordHash))) {
    return res.status(401).json({ error:'Invalid email or password' });
  }
  const token = jwt.sign({ sub:admin.id, email:admin.email, name:admin.name }, jwtSecret, { expiresIn:process.env.JWT_EXPIRES_IN || '8h' });
  res.json({ token, admin:{ id:admin.id, name:admin.name, email:admin.email } });
}));
app.get('/api/auth/me', auth, asyncRoute(async (req,res) => {
  const admin = await prisma.admin.findUnique({ where:{ id:req.admin.sub }, select:{ id:true,name:true,email:true } });
  if (!admin) return res.status(401).json({ error:'Admin account no longer exists' });
  res.json({ admin });
}));
app.post('/api/auth/change-password', auth, asyncRoute(async(req,res)=>{const p=z.object({currentPassword:z.string().min(1).max(200),newPassword:z.string().min(8).max(200)}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'New password must contain at least 8 characters'});const admin=await prisma.admin.findUnique({where:{id:req.admin.sub}});if(!admin||!(await bcrypt.compare(p.data.currentPassword,admin.passwordHash)))return res.status(400).json({error:'Current password is incorrect'});const passwordHash=await bcrypt.hash(p.data.newPassword,12);await prisma.admin.update({where:{id:admin.id},data:{passwordHash}});res.json({ok:true});}));


const customerRegisterSchema=z.object({name:z.string().trim().min(2).max(120),email:z.string().email().max(180),phone:z.string().trim().min(7).max(30),address:z.string().max(300).optional(),city:z.string().max(100).optional(),pincode:z.string().max(12).optional(),password:z.string().min(8).max(200)});
const customerLoginSchema=z.object({email:z.string().email(),password:z.string().min(1).max(200)});
const customerToken=customer=>jwt.sign({sub:customer.id,email:customer.email,role:'customer'},jwtSecret,{expiresIn:'30d'});
const customerSafe=customer=>({id:customer.id,name:customer.name,email:customer.email,phone:customer.phone,address:customer.address,city:customer.city,pincode:customer.pincode});
app.post('/api/customer/register',rateLimit({windowMs:15*60*1000,limit:5,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{const p=customerRegisterSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Please complete the required details'});const email=p.data.email.toLowerCase();if(await prisma.customer.findUnique({where:{email}}))return res.status(409).json({error:'An account with this email already exists. Please sign in.'});const {password,...profile}=p.data;const passwordHash=await bcrypt.hash(password,12);const customer=await prisma.customer.create({data:{...profile,email,passwordHash}});res.status(201).json({token:customerToken(customer),customer:customerSafe(customer)});}));
app.post('/api/customer/login',rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{const p=customerLoginSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Enter a valid email and password'});const customer=await prisma.customer.findUnique({where:{email:p.data.email.toLowerCase()}});if(!customer||!(await bcrypt.compare(p.data.password,customer.passwordHash)))return res.status(401).json({error:'Email or password is incorrect'});res.json({token:customerToken(customer),customer:customerSafe(customer)});}));
app.get('/api/customer/me',customerAuth,asyncRoute(async(req,res)=>{const customer=await prisma.customer.findUnique({where:{id:req.customer.sub}});if(!customer)return res.status(401).json({error:'Account not found'});res.json({customer:customerSafe(customer)});}));
app.post('/api/customer/change-password',customerAuth,asyncRoute(async(req,res)=>{const p=z.object({currentPassword:z.string().min(1).max(200),newPassword:z.string().min(8).max(200)}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'New password must contain at least 8 characters'});const customer=await prisma.customer.findUnique({where:{id:req.customer.sub}});if(!customer||!(await bcrypt.compare(p.data.currentPassword,customer.passwordHash)))return res.status(400).json({error:'Current password is incorrect'});const passwordHash=await bcrypt.hash(p.data.newPassword,12);await prisma.customer.update({where:{id:customer.id},data:{passwordHash}});res.json({ok:true});}));
app.patch('/api/customer/me',customerAuth,asyncRoute(async(req,res)=>{const p=customerRegisterSchema.omit({password:true,email:true}).partial().safeParse(req.body);if(!p.success)return res.status(400).json({error:'Please check your profile details'});const customer=await prisma.customer.update({where:{id:req.customer.sub},data:p.data});res.json({customer:customerSafe(customer)});}));
const quoteSchema=z.object({items:z.array(z.object({productCode:z.string().max(40).optional(),name:z.string().trim().min(1).max(160),category:z.string().max(80).optional(),quantity:z.number().int().min(1).max(10000).default(1)})).min(1).max(50),projectType:z.string().max(100).optional(),requirements:z.string().max(5000).optional(),dimensions:z.string().max(500).optional(),budget:z.string().max(100).optional(),timeline:z.string().max(100).optional(),attachmentUrl:z.string().url().max(2000).optional().or(z.literal(''))});
app.post('/api/customer/quotations',customerAuth,asyncRoute(async(req,res)=>{
 const p=quoteSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Please review your quotation details'});
 const input=p.data, codes=[...new Set(input.items.map(i=>i.productCode).filter(Boolean))];
 let adminReply=null,status='RECEIVED';
 if(codes.length && input.items.every(i=>i.productCode)){
  const products=await prisma.product.findMany({where:{productCode:{in:codes},active:true}});
  const byCode=new Map(products.map(x=>[x.productCode,x]));
  if(input.items.every(i=>byCode.has(i.productCode))){
   const lines=input.items.map(i=>{const product=byCode.get(i.productCode);return {description:product.name,productCode:product.productCode,category:product.category,imageUrl:product.imageUrl||'',quantity:i.quantity,unitPricePaise:product.pricePaise,lineTotalPaise:product.pricePaise*i.quantity};});
   const subtotalPaise=lines.reduce((sum,i)=>sum+i.lineTotalPaise,0);
   adminReply={items:lines,subtotalPaise,discountPaise:0,gstRateBasisPoints:0,gstPaise:0,totalPaise:subtotalPaise,validity:'7 days',terms:'Product availability and final delivery charges will be confirmed by our team.',message:'Your product quotation has been prepared automatically using the current Interior Galaxy catalogue rates. Please contact us if you would like to confirm availability or discuss alternatives.',imageUrl:lines.find(i=>i.imageUrl)?.imageUrl||'',preparedAt:new Date().toISOString(),autoGenerated:true};
   status='QUOTED';
  }
 }
 if(!adminReply){const gallery=await prisma.serviceGalleryItem.findMany({where:{service:input.projectType||'',active:true},orderBy:{createdAt:'asc'}});if(gallery.length){const images=gallery.map(x=>x.imageDataUrl);adminReply={items:[{description:input.projectType,quantity:1,unitPricePaise:0,negotiable:true,lineTotalPaise:0,imageUrls:images}],subtotalPaise:0,discountPaise:0,gstRateBasisPoints:0,gstPaise:0,totalPaise:0,validity:'7 days',terms:'Pricing is negotiable and will be confirmed after discussing measurements, materials and finish.',message:'Thank you for your request. Here are our selected design references for '+input.projectType+'. Our team will contact you shortly.',preparedAt:new Date().toISOString(),autoGenerated:true};status='QUOTED';}} const quotation=await prisma.quotation.create({data:{quotationNumber:'IG-Q-'+randomUUID().slice(0,8).toUpperCase(),customerId:req.customer.sub,...input,adminReply,status}});
 res.status(201).json({quotation});
}));
app.get('/api/customer/quotations',customerAuth,asyncRoute(async(req,res)=>{const quotations=await prisma.quotation.findMany({where:{customerId:req.customer.sub},include:{messages:{orderBy:{createdAt:'asc'}}},orderBy:{createdAt:'desc'}});res.json({quotations});}));
app.patch('/api/customer/quotations/:id/decision',customerAuth,asyncRoute(async(req,res)=>{
 const id=idSchema.parse(req.params.id);
 const p=z.object({decision:z.enum(['ACCEPTED','DECLINED','FOLLOW_UP'])}).safeParse(req.body);
 if(!p.success)return res.status(400).json({error:'Choose approve, decline or connect later.'});
 const quotation=await prisma.quotation.findFirst({where:{id,customerId:req.customer.sub}});
 if(!quotation)return res.status(404).json({error:'Quotation not found in your account.'});
 if(quotation.status!=='QUOTED'&&quotation.status!=='FOLLOW_UP')return res.status(409).json({error:'This quotation is not awaiting a customer decision.'});
 const updated=await prisma.quotation.update({where:{id},data:{status:p.data.decision}});
 res.json({quotation:updated});
}));
app.post('/api/track-request',asyncRoute(async(req,res)=>{const p=z.object({quotationNumber:z.string().trim().min(6).max(40),email:z.string().trim().email().max(180)}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Enter a valid request number and email address'});const request=await prisma.quotation.findFirst({where:{quotationNumber:{equals:p.data.quotationNumber,mode:'insensitive'},customer:{is:{email:p.data.email.toLowerCase()}}},select:{quotationNumber:true,projectType:true,status:true,createdAt:true,updatedAt:true,adminReply:true}});if(!request)return res.status(404).json({error:'We could not find a request matching those details. Check the request number and registered email.'});res.json({request:{quotationNumber:request.quotationNumber,projectType:request.projectType,status:request.status,createdAt:request.createdAt,updatedAt:request.updatedAt,reply:request.adminReply?.message||''}});}));
app.delete('/api/customer/quotations/:id',customerAuth,asyncRoute(async(req,res)=>{const id=idSchema.parse(req.params.id);const result=await prisma.quotation.deleteMany({where:{id,customerId:req.customer.sub}});if(!result.count)return res.status(404).json({error:'Quotation not found in your account'});res.status(204).end();}));

// Public service image gallery. Images are automatically attached to matching quotation requests.
app.get('/api/service-gallery',asyncRoute(async(req,res)=>{const service=String(req.query.service||'');const where={active:true,...(service?{service}:{})};const items=await prisma.serviceGalleryItem.findMany({where,orderBy:{createdAt:'asc'}});res.json({items:items.map(x=>({id:x.id,service:x.service,title:x.title,imageDataUrl:x.imageDataUrl}))});}));

// Public product catalogue
app.get('/api/products', asyncRoute(async (_req,res) => {
  const products = await prisma.product.findMany({ where:{ active:true }, orderBy:{ createdAt:'desc' } });
  res.json({ products });
}));
app.get('/api/products/coming-soon',asyncRoute(async(_req,res)=>{const products=await prisma.product.findMany({where:{active:true,isComingSoon:true},orderBy:{updatedAt:'desc'},take:6});res.json({products});}));
app.post('/api/client-errors',rateLimit({windowMs:15*60*1000,limit:30,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{const p=z.object({level:z.enum(['ERROR','WARN']).default('ERROR'),source:z.string().max(80).default('CUSTOMER_SITE'),message:z.string().trim().min(1).max(600),details:z.string().max(5000).optional()}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Invalid error report'});await prisma.systemLog.create({data:{id:randomUUID(),...p.data,details:p.data.details||''}});res.status(201).json({received:true});}));
app.post('/api/enquiries', rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false}), asyncRoute(async (req,res) => {
  const parsed = enquirySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error:'Please check the enquiry details', details:parsed.error.flatten() });
  const enquiry = await prisma.enquiry.create({ data:parsed.data });
  res.status(201).json({ enquiry:{ id:enquiry.id, status:enquiry.status } });
}));

// Public completed-project showcase
app.get('/api/projects', asyncRoute(async (_req,res) => {
  const projects = await prisma.project.findMany({ where:{ status:'COMPLETED' }, orderBy:{ createdAt:'desc' }, select:{ id:true,title:true,description:true,service:true,spaceType:true,status:true,imageUrl:true,createdAt:true } });
  res.json({ projects:projects.map(projectForApi) });
}));


// Public catalogue directory (each item opens its Google Drive catalogue)
app.get('/api/banners',asyncRoute(async(_req,res)=>{const slides=await prisma.bannerSlide.findMany({where:{active:true},orderBy:[{sortOrder:'asc'},{createdAt:'asc'}]});res.json({slides:slides.map(({imageDataUrl,...slide})=>({...slide,imageUrl:imageDataUrl}))});}));

app.get('/api/catalogues', asyncRoute(async (_req,res) => {
  const catalogues = await prisma.catalogue.findMany({ where:{ active:true }, orderBy:{ category:'asc' } });
  res.json({ catalogues });
}));
 
// Admin-only operations
app.use('/api/admin', auth);
const bannerSchema=z.object({headline:z.string().trim().min(2).max(100),subtitle:z.string().trim().max(220).default(''),buttonText:z.string().trim().max(40).default('Explore Catalogue'),buttonLink:z.string().trim().max(500).refine(v=>!v||(v.startsWith('/')&&!v.startsWith('//'))||/^https:\/\//i.test(v),'Use a site path or HTTPS link').default('/catalogue.html'),imageDataUrl:z.string().max(6_500_000).regex(/^data:image\/(jpeg|png|webp);base64,/i,'Upload a JPG, PNG or WebP image').optional().or(z.literal('')),active:z.boolean().default(true),sortOrder:z.number().int().min(0).max(1000).default(0)});
const announcementSchema=z.object({enabled:z.boolean(),type:z.enum(['OFFER','NEW_ARRIVAL','NOTICE']),message:z.string().trim().max(240),linkText:z.string().trim().max(40).default(''),linkUrl:z.string().trim().max(500).refine(v=>!v||(v.startsWith('/')&&!v.startsWith('//'))||/^https:\/\//i.test(v),'Use a site path or HTTPS link').default(''),imageUrl:z.string().trim().max(1000).refine(v=>!v||/^https:\/\//i.test(v),'Use a public HTTPS image URL').default(''),imageAlt:z.string().trim().max(120).default('')});
app.get('/api/admin/banners',asyncRoute(async(_req,res)=>res.json({slides:await prisma.bannerSlide.findMany({orderBy:[{sortOrder:'asc'},{createdAt:'asc'}]})})));
app.post('/api/admin/banners',asyncRoute(async(req,res)=>{const p=bannerSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Add a headline and upload a JPG, PNG or WebP banner image.'});if(!p.data.imageDataUrl)return res.status(400).json({error:'Choose a banner image before saving.'});const slide=await prisma.bannerSlide.create({data:{id:randomUUID(),...p.data}});res.status(201).json({slide});}));
app.patch('/api/admin/banners/:id',asyncRoute(async(req,res)=>{const p=bannerSchema.partial().safeParse(req.body);if(!p.success)return res.status(400).json({error:'Check the banner fields and image.'});const slide=await prisma.bannerSlide.update({where:{id:idSchema.parse(req.params.id)},data:p.data});res.json({slide});}));
app.put('/api/admin/banners/reorder',asyncRoute(async(req,res)=>{const p=z.object({ids:z.array(z.string().min(1)).min(1).max(30)}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Choose a valid slide order.'});await prisma.$transaction(p.data.ids.map((id,index)=>prisma.bannerSlide.update({where:{id},data:{sortOrder:index}})));res.json({ok:true});}));
app.delete('/api/admin/banners/:id',asyncRoute(async(req,res)=>{const slide=await prisma.bannerSlide.delete({where:{id:idSchema.parse(req.params.id)}});res.json({deleted:true,id:slide.id});}));
app.get('/api/admin/announcement',asyncRoute(async(_req,res)=>{const announcement=await prisma.websiteAnnouncement.findUnique({where:{id:'main'}});res.json({announcement:announcement||{id:'main',enabled:false,type:'OFFER',message:'',linkText:'',linkUrl:''}});}));
app.put('/api/admin/announcement',asyncRoute(async(req,res)=>{const p=announcementSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Check the announcement fields and link.'});const announcement=await prisma.websiteAnnouncement.upsert({where:{id:'main'},create:{id:'main',...p.data},update:p.data});res.json({announcement});}));
app.get('/api/admin/system-logs',asyncRoute(async(_req,res)=>{const logs=await prisma.systemLog.findMany({orderBy:{createdAt:'desc'},take:100});res.json({logs});}));
app.patch('/api/admin/system-logs/:id/review',asyncRoute(async(req,res)=>{const log=await prisma.systemLog.update({where:{id:idSchema.parse(req.params.id)},data:{reviewedAt:new Date()}});res.json({log});}));
app.delete('/api/admin/system-logs/:id',asyncRoute(async(req,res)=>{const id=idSchema.parse(req.params.id);const log=await prisma.systemLog.delete({where:{id}});res.json({deleted:true,id:log.id});}));
app.get('/api/admin/quotations', asyncRoute(async (_req,res) => res.json({quotations:await prisma.quotation.findMany({include:{customer:{select:{name:true,email:true,phone:true}},messages:{orderBy:{createdAt:'asc'}}},orderBy:{createdAt:'desc'}})})));
app.get('/api/admin/service-gallery',asyncRoute(async(_req,res)=>res.json({items:await prisma.serviceGalleryItem.findMany({where:{active:true},orderBy:{createdAt:'desc'}})})));
app.post('/api/admin/service-gallery',asyncRoute(async(req,res)=>{const p=z.object({service:z.string().min(2).max(100),title:z.string().min(2).max(160),imageDataUrl:z.string().max(1800000).startsWith('data:image/')}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Upload one JPG, PNG or WebP image up to 1.2 MB'});const count=await prisma.serviceGalleryItem.count({where:{service:p.data.service,active:true}});if(count>=3)return res.status(409).json({error:'You can keep up to 3 active reference images per service.'});const item=await prisma.serviceGalleryItem.create({data:{id:randomUUID(),...p.data}});res.status(201).json({item});}));
app.delete('/api/admin/service-gallery/:id',asyncRoute(async(req,res)=>{const item=await prisma.serviceGalleryItem.update({where:{id:idSchema.parse(req.params.id)},data:{active:false}});res.json({item});}));
app.get('/api/admin/quotations/:id/messages',asyncRoute(async(req,res)=>{const id=idSchema.parse(req.params.id);const quotation=await prisma.quotation.findUnique({where:{id},select:{id:true}});if(!quotation)return res.status(404).json({error:'Quotation not found'});res.json({messages:await prisma.quotationMessage.findMany({where:{quotationId:id},orderBy:{createdAt:'asc'}})});}));
app.post('/api/admin/quotations/:id/messages',asyncRoute(async(req,res)=>{const id=idSchema.parse(req.params.id);const p=messageSchema.safeParse(req.body);if(!p.success)return res.status(400).json({error:'Enter a message or attach one file'});if(!await prisma.quotation.findUnique({where:{id},select:{id:true}}))return res.status(404).json({error:'Quotation not found'});const message=await prisma.quotationMessage.create({data:{id:randomUUID(),quotationId:id,senderRole:'ADMIN',...p.data}});res.status(201).json({message});}));
app.delete('/api/admin/quotations/:id/messages/:messageId',asyncRoute(async(req,res)=>{const quotationId=idSchema.parse(req.params.id);const messageId=idSchema.parse(req.params.messageId);const message=await prisma.quotationMessage.findFirst({where:{id:messageId,quotationId},select:{id:true}});if(!message)return res.status(404).json({error:'Message not found in this quotation'});await prisma.quotationMessage.delete({where:{id:messageId}});res.json({ok:true,id:messageId});}));
app.get('/api/customer/quotations/:id/messages',customerAuth,asyncRoute(async(req,res)=>{const id=idSchema.parse(req.params.id);const q=await prisma.quotation.findFirst({where:{id,customerId:req.customer.sub},select:{id:true}});if(!q)return res.status(404).json({error:'Quotation not found'});res.json({messages:await prisma.quotationMessage.findMany({where:{quotationId:id},orderBy:{createdAt:'asc'}})});}));
app.post('/api/customer/quotations/:id/messages',customerAuth,asyncRoute(async(req,res)=>{const id=idSchema.parse(req.params.id);const p=z.object({body:z.string().trim().min(1).max(3000)}).safeParse(req.body);if(!p.success)return res.status(400).json({error:'Write a message before sending'});const q=await prisma.quotation.findFirst({where:{id,customerId:req.customer.sub},select:{id:true}});if(!q)return res.status(404).json({error:'Quotation not found'});const message=await prisma.quotationMessage.create({data:{id:randomUUID(),quotationId:id,senderRole:'CUSTOMER',body:p.data.body}});res.status(201).json({message});}));

app.patch('/api/admin/quotations/:id/status', asyncRoute(async (req,res) => { const status=z.enum(['RECEIVED','REVIEWING','QUOTED','ACCEPTED','DECLINED']).safeParse(req.body.status); if(!status.success)return res.status(400).json({error:'Invalid quotation status'}); const quotation=await prisma.quotation.update({where:{id:idSchema.parse(req.params.id)},data:{status:status.data}});res.json({quotation});}));
const quotationReplySchema=z.object({
  items:z.array(z.object({description:z.string().trim().min(2).max(240),quantity:z.number().int().min(1).max(10000),unitPricePaise:z.number().int().nonnegative(),negotiable:z.boolean().optional(),imageUrls:z.array(z.string().max(1800000).refine(v=>v.startsWith('data:image/')||v.startsWith('https://'),'Use uploaded images or HTTPS image URLs')).max(3).optional()})).min(1).max(30).optional(),
  description:z.string().trim().min(2).max(240).optional(),quantity:z.number().int().min(1).max(10000).optional(),unitPricePaise:z.number().int().nonnegative().optional(),
  discountPaise:z.number().int().nonnegative().optional(),gstRateBasisPoints:z.number().int().min(0).max(2800).optional(),validity:z.string().max(120).optional(),
  terms:z.string().max(3000).optional(),message:z.string().max(3000).optional(),
  imageUrl:z.string().max(7_000_000).refine(v=>!v||v.startsWith('data:image/')||v.startsWith('https://'),'Use an image upload or HTTPS image URL').optional().or(z.literal(''))
}).refine(v=>(v.items&&v.items.length)||(v.description&&v.quantity&&v.unitPricePaise!==undefined),{message:'Add at least one priced quotation item'});
app.patch('/api/admin/quotations/:id/reply',asyncRoute(async(req,res)=>{
  const p=quotationReplySchema.safeParse(req.body);
  if(!p.success)return res.status(400).json({error:'Please check the quotation line items and reply details'});
  const x=p.data, lines=x.items||[{description:x.description,quantity:x.quantity,unitPricePaise:x.unitPricePaise}];
  const items=lines.map(i=>({...i,unitPricePaise:i.negotiable?0:i.unitPricePaise,lineTotalPaise:(i.negotiable?0:i.unitPricePaise)*i.quantity}));
  const subtotalPaise=items.reduce((sum,i)=>sum+i.lineTotalPaise,0), discountPaise=Math.min(x.discountPaise||0,subtotalPaise);
  const taxable=subtotalPaise-discountPaise, gstRateBasisPoints=x.gstRateBasisPoints||0, gstPaise=Math.round(taxable*gstRateBasisPoints/10000);
  const adminReply={items,subtotalPaise,discountPaise,gstRateBasisPoints,gstPaise,totalPaise:taxable+gstPaise,validity:x.validity||'7 days',terms:x.terms||'',message:x.message||'',imageUrl:x.imageUrl||'',preparedAt:new Date().toISOString()};
  const quotation=await prisma.quotation.update({where:{id:idSchema.parse(req.params.id)},data:{adminReply,status:'QUOTED'}});
  res.json({quotation});
}));
app.get('/api/admin/diagnostics',asyncRoute(async(_req,res)=>{
 const checks=[];
 try{
  await prisma.$queryRaw`SELECT 1`;
  checks.push({name:'Database connection',status:'PASS',detail:'Neon PostgreSQL responded successfully.'});
  const [products,bills,quotations,projects,catalogues,enquiries,negativeStock,unreviewedErrors]=await Promise.all([prisma.product.count(),prisma.bill.count(),prisma.quotation.count(),prisma.project.count(),prisma.catalogue.count(),prisma.enquiry.count(),prisma.product.count({where:{stock:{lt:0}}}),prisma.systemLog.count({where:{reviewedAt:null,createdAt:{gte:new Date(Date.now()-7*24*60*60*1000)}}})]);
  checks.push({name:'Admin authentication',status:'PASS',detail:'Authenticated diagnostics request accepted.'});
  checks.push({name:'Inventory integrity',status:negativeStock===0?'PASS':'FAIL',detail:products+' product records; '+negativeStock+' products with invalid negative stock.'});
  checks.push({name:'Billing service',status:'PASS',detail:bills+' invoices recorded.'});
  checks.push({name:'Quotation service',status:'PASS',detail:quotations+' quotation requests recorded.'});
  checks.push({name:'Projects service',status:'PASS',detail:projects+' project records available.'});
  checks.push({name:'Catalogue service',status:'PASS',detail:catalogues+' catalogue records available.'});
  checks.push({name:'Enquiry service',status:'PASS',detail:enquiries+' customer enquiries recorded.'});
   checks.push({name:'Website error monitoring',status:unreviewedErrors===0?'PASS':'WARN',detail:unreviewedErrors+' unreviewed browser errors reported in the last 7 days. Review and resolve these reports; warnings do not mean the API or database is offline.'});
  res.json({ok:true,checkedAt:new Date().toISOString(),checks});
 }catch(error){
  checks.push({name:'Database-backed services',status:'FAIL',detail:'Database query failed. Check Neon connectivity and backend logs.'});
  res.status(503).json({ok:false,checkedAt:new Date().toISOString(),checks});
 }
}));
app.get('/api/admin/overview', asyncRoute(async (_req,res) => {
  const [products,enquiries,projects,newEnquiries] = await Promise.all([
    prisma.product.count(),prisma.enquiry.count(),prisma.project.count(),
    prisma.enquiry.count({ where:{ status:'NEW' } })
  ]);
  res.json({ products,enquiries,projects,newEnquiries });
}));
app.get('/api/admin/products', asyncRoute(async (req,res) => { const search=String(req.query.search||'').trim(),deleted=req.query.deleted==='1'; const where={active:!deleted,...(search?{OR:[{productCode:{contains:search,mode:'insensitive'}},{name:{contains:search,mode:'insensitive'}},{category:{contains:search,mode:'insensitive'}}]}:{})}; const products=await prisma.product.findMany({where,orderBy:{createdAt:'desc'}}); res.json({products}); }));
app.post('/api/admin/products', asyncRoute(async (req,res) => {
  const p=productSchema.safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid product',details:p.error.flatten()});
  let productCode=p.data.productCode?.trim(); if(!productCode){const [sequence]=await prisma.$queryRaw`SELECT nextval('product_code_seq')::bigint AS value`;productCode='IG-'+String(sequence.value).padStart(6,'0');}
  if(await prisma.product.findUnique({where:{productCode}}))return res.status(409).json({error:'That product code is already in use. Enter a unique code.'});
  const data={...p.data};delete data.productCode;if(data.imageUrl)data.imageUrl=normalizeProductImageUrl(data.imageUrl);const product=await prisma.product.create({data:{...data,productCode}}); res.status(201).json({product});
}));
app.patch('/api/admin/products/:id', asyncRoute(async (req,res) => {
  const p=productSchema.partial().safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid product'});
  const data={...p.data};if(data.imageUrl)data.imageUrl=normalizeProductImageUrl(data.imageUrl);const product=await prisma.product.update({where:{id:idSchema.parse(req.params.id)},data}); res.json({product});
}));
app.delete('/api/admin/products/:id', asyncRoute(async (req,res) => {
  await prisma.product.update({where:{id:idSchema.parse(req.params.id)},data:{active:false}}); res.status(204).end();
}));
app.delete('/api/admin/products/:id/permanent', asyncRoute(async (req,res) => {
  const productId=idSchema.parse(req.params.id);
  const product=await prisma.product.findUnique({where:{id:productId}});
  if(!product) return res.status(404).json({error:'Product not found'});
  if(product.active) return res.status(409).json({error:'Move the product to Deleted products before permanently deleting it.'});
  await prisma.product.delete({where:{id:productId}});
  res.status(204).end();
}));


const billSchema=z.object({
  customerName:z.string().trim().min(2).max(160),
  customerPhone:z.string().max(30).optional(),
  items:z.array(z.object({productCode:z.string().min(1),quantity:z.number().int().min(1).max(10000)})).min(1).max(100),
  discountPaise:z.number().int().nonnegative().optional(),
  gstRateBasisPoints:z.number().int().min(0).max(2800).optional(),
  notes:z.string().max(2000).optional()
});
app.get('/api/admin/bills', asyncRoute(async (_req,res) => res.json({bills:await prisma.bill.findMany({orderBy:{createdAt:'desc'}})})));
app.post('/api/admin/bills', asyncRoute(async (req,res) => {
  const parsed=billSchema.safeParse(req.body);
  if(!parsed.success) return res.status(400).json({error:'Check customer and bill details',details:parsed.error.flatten()});
  const input=parsed.data;
  const quantities=new Map();
  for(const line of input.items)quantities.set(line.productCode,(quantities.get(line.productCode)||0)+line.quantity);
  const codes=[...quantities.keys()];
  const [seq]=await prisma.$queryRaw`SELECT nextval('invoice_number_seq')::bigint AS value`;
  const invoiceNumber='IG-INV-'+String(seq.value).padStart(6,'0');
  try {
   const bill=await prisma.$transaction(async tx=>{
    const products=await tx.product.findMany({where:{productCode:{in:codes},active:true}});
    const byCode=new Map(products.map(p=>[p.productCode,p]));
    if(codes.some(code=>!byCode.has(code))){const e=new Error('One or more active product codes were not found');e.code='INVALID_PRODUCT';throw e;}
    for(const [code,qty] of quantities){const p=byCode.get(code);if(p.stock<qty){const e=new Error('Insufficient stock for '+p.name+' ('+code+'). Available: '+p.stock+', requested: '+qty);e.code='INSUFFICIENT_STOCK';throw e;}}
    const items=[];
    for(const [code,qty] of quantities){
     const p=byCode.get(code);
     const changed=await tx.product.updateMany({where:{id:p.id,active:true,stock:{gte:qty}},data:{stock:{decrement:qty}}});
     if(changed.count!==1){const e=new Error('Stock changed while this invoice was being created. Refresh inventory and try again.');e.code='INSUFFICIENT_STOCK';throw e;}
     const after=await tx.product.findUnique({where:{id:p.id},select:{stock:true}});
     const stockAfter=after.stock,stockBefore=stockAfter+qty;
     items.push({productCode:p.productCode,name:p.name,category:p.category,imageUrl:p.imageUrl||'',quantity:qty,unitPricePaise:p.pricePaise,lineTotalPaise:p.pricePaise*qty,stockBefore,stockAfter});
    }
    const subtotalPaise=items.reduce((sum,i)=>sum+i.lineTotalPaise,0);
    const discountPaise=Math.min(input.discountPaise||0,subtotalPaise);
    const taxable=subtotalPaise-discountPaise;
    const gstRateBasisPoints=input.gstRateBasisPoints||0;
    const gstPaise=Math.round(taxable*gstRateBasisPoints/10000);
    const totalPaise=taxable+gstPaise;
    return tx.bill.create({data:{invoiceNumber,customerName:input.customerName,customerPhone:input.customerPhone||'',items,subtotalPaise,discountPaise,gstRateBasisPoints,gstPaise,totalPaise,notes:input.notes||''}});
   });
   res.status(201).json({bill,inventoryUpdated:true});
  } catch(error) {
   if(error.code==='INSUFFICIENT_STOCK')return res.status(409).json({error:error.message,code:error.code});
   if(error.code==='INVALID_PRODUCT')return res.status(400).json({error:error.message});
   throw error;
  }
}));

const returnSchema=z.object({originalBillId:z.string().min(1),productCode:z.string().min(1),quantity:z.number().int().min(1).max(10000),reason:z.string().max(500).optional()});
app.get('/api/admin/returns', asyncRoute(async (_req,res) => res.json({returns:await prisma.goodsReturn.findMany({orderBy:{createdAt:'desc'},take:200})})));
app.post('/api/admin/returns', asyncRoute(async (req,res) => {
 const parsed=returnSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Check return details',details:parsed.error.flatten()});
 const input=parsed.data;
 try{
  const returnRecord=await prisma.$transaction(async tx=>{
   const bill=await tx.bill.findUnique({where:{id:input.originalBillId}});
   if(!bill){const e=new Error('Original invoice was not found');e.code='BILL_NOT_FOUND';throw e;}
   const original=(Array.isArray(bill.items)?bill.items:[]).find(item=>item.productCode===input.productCode);
   if(!original){const e=new Error('Product is not part of the selected invoice');e.code='RETURN_PRODUCT_MISSING';throw e;}
   const previous=await tx.goodsReturn.findMany({where:{originalBillId:bill.id}});
   const already=previous.reduce((sum,r)=>sum+(Array.isArray(r.items)?r.items.filter(i=>i.productCode===input.productCode).reduce((n,i)=>n+i.quantity,0):0),0);
   if(input.quantity>original.quantity-already){const e=new Error('Return quantity exceeds the remaining quantity on this invoice');e.code='RETURN_LIMIT';throw e;}
   const product=await tx.product.findUnique({where:{productCode:input.productCode}});
   if(!product){const e=new Error('The original product no longer exists in inventory');e.code='RETURN_PRODUCT_MISSING';throw e;}
   await tx.product.update({where:{id:product.id},data:{stock:{increment:input.quantity}}});
   const unitPricePaise=Number(original.unitPricePaise)||0;
   const lineTotalPaise=unitPricePaise*input.quantity;
   return tx.goodsReturn.create({data:{returnNumber:'IG-RET-'+Date.now()+'-'+randomUUID().slice(0,4).toUpperCase(),originalBillId:bill.id,originalInvoiceNumber:bill.invoiceNumber,customerName:bill.customerName,items:[{productCode:original.productCode,name:original.name,category:original.category||'',quantity:input.quantity,unitPricePaise,lineTotalPaise}],totalPaise:lineTotalPaise,reason:input.reason||''}});
  },{isolationLevel:'Serializable'});
  res.status(201).json({returnRecord,inventoryUpdated:true});
 }catch(error){
  if(error.code==='RETURN_LIMIT')return res.status(409).json({error:error.message});
  if(error.code==='BILL_NOT_FOUND')return res.status(404).json({error:error.message});
  if(error.code==='RETURN_PRODUCT_MISSING')return res.status(400).json({error:error.message});
  if(error.code==='P2034')return res.status(409).json({error:'Another return was processed at the same time. Refresh the invoice and try again.'});
  throw error;
 }
}));

const catalogueResumableSchema = z.object({title:z.string().trim().min(2).max(160),category:z.string().trim().min(2).max(80),fileName:z.string().trim().min(1).max(180),mimeType:z.enum(['application/pdf','image/jpeg','image/png','image/webp']),fileSize:z.number().int().positive().max(10*1024*1024)});
const catalogueChunkSchema = z.object({sessionUrl:z.string().url().max(3000),start:z.number().int().nonnegative(),total:z.number().int().positive().max(10*1024*1024),mimeType:z.enum(['application/pdf','image/jpeg','image/png','image/webp']),dataBase64:z.string().min(1).max(800000)});
const catalogueFinalizeSchema = z.object({uploadNonce:z.string().uuid(),fileId:z.string().min(5).max(200),title:z.string().trim().min(2).max(160),category:z.string().trim().min(2).max(80),mimeType:z.enum(['application/pdf','image/jpeg','image/png','image/webp']),fileSize:z.number().int().positive().max(10*1024*1024),catalogueId:z.string().min(1).optional()});
const safeDriveUploadSession = value => {try{const url=new URL(value);return url.protocol==='https:'&&url.hostname==='www.googleapis.com'&&url.pathname==='/upload/drive/v3/files'&&!!url.searchParams.get('upload_id')}catch{return false}};

app.post('/api/admin/catalogues/upload-session',rateLimit({windowMs:15*60*1000,limit:20,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{
 const parsed=catalogueResumableSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Choose a category and a supported file up to 10 MB.'});
 const input=parsed.data,accessToken=await getGoogleDriveAccessToken(req.admin.sub),uploadNonce=randomUUID();
 const safeName=input.fileName.replace(/[\\/\\0\\r\\n]/g,'_').slice(0,180);
 const metadata={name:safeName,mimeType:input.mimeType,description:'Interior Galaxy catalogue · '+input.category,appProperties:{igAdminId:req.admin.sub,igUploadNonce:uploadNonce}};
 const response=await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,mimeType,size,webViewLink,appProperties',{method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':input.mimeType,'X-Upload-Content-Length':String(input.fileSize)},body:JSON.stringify(metadata)});
 const sessionUrl=response.headers.get('location');
 if(!response.ok||!sessionUrl||!safeDriveUploadSession(sessionUrl)){const detail=await response.text().catch(()=> '');console.error('Google Drive resumable session creation failed:',response.status,detail.slice(0,500));return res.status(502).json({error:'Google Drive could not start the catalogue upload. Check the Drive connection and try again.'})}
 res.json({sessionUrl,uploadNonce,chunkSize:512*1024});
}));
app.post('/api/admin/catalogues/upload-chunk',rateLimit({windowMs:15*60*1000,limit:250,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{
 const parsed=catalogueChunkSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid catalogue upload chunk.'});
 const input=parsed.data;if(!safeDriveUploadSession(input.sessionUrl))return res.status(400).json({error:'Invalid or expired Google Drive upload session.'});
 const chunk=Buffer.from(input.dataBase64,'base64');
 if(!chunk.length||chunk.length>512*1024||chunk.toString('base64').replace(/=+$/,'')!==input.dataBase64.replace(/=+$/,'')||input.start+chunk.length>input.total||input.start%(512*1024)!==0||(input.start===0&&!validateCatalogueFile(chunk,input.mimeType)))return res.status(400).json({error:'The file content does not match its selected type, or the upload chunk is invalid.'});
 const end=input.start+chunk.length-1,response=await fetch(input.sessionUrl,{method:'PUT',headers:{'Content-Type':input.mimeType,'Content-Range':'bytes '+input.start+'-'+end+'/'+input.total},body:chunk});
 if(response.status===308)return res.json({complete:false,uploadedBytes:end+1});
 const uploaded=await response.json().catch(()=>({}));
 if((response.status===200||response.status===201)&&uploaded.id)return res.json({complete:true,uploadedFile:{id:uploaded.id,name:uploaded.name,mimeType:uploaded.mimeType}});
 console.error('Google Drive resumable chunk failed:',response.status,uploaded?.error?.message||'unknown error');return res.status(502).json({error:'Google Drive could not finish the catalogue upload. Please retry the upload.'});
}));
app.post('/api/admin/catalogues/upload-finalize',rateLimit({windowMs:15*60*1000,limit:20,standardHeaders:true,legacyHeaders:false}),asyncRoute(async(req,res)=>{
 const parsed=catalogueFinalizeSchema.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid catalogue upload completion details.'});
 const input=parsed.data,accessToken=await getGoogleDriveAccessToken(req.admin.sub);
 const fileResponse=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(input.fileId)+'?fields=id,name,mimeType,size,webViewLink,appProperties',{headers:{Authorization:'Bearer '+accessToken}});
 const uploaded=await fileResponse.json().catch(()=>({}));
 if(!fileResponse.ok||uploaded.appProperties?.igAdminId!==req.admin.sub||uploaded.appProperties?.igUploadNonce!==input.uploadNonce||uploaded.mimeType!==input.mimeType||Number(uploaded.size)!==input.fileSize||input.fileSize>10*1024*1024)return res.status(400).json({error:'The uploaded file could not be verified. Please upload it again.'});
 const permissionResponse=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(uploaded.id)+'/permissions?supportsAllDrives=true',{method:'POST',headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},body:JSON.stringify({type:'anyone',role:'reader',allowFileDiscovery:false})});
 if(!permissionResponse.ok){await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(uploaded.id),{method:'DELETE',headers:{Authorization:'Bearer '+accessToken}}).catch(()=>{});const error=new Error('Google Drive uploaded the file but could not enable public viewer access. Check your Drive sharing policy and try again.');error.status=502;throw error}
 const driveUrl=uploaded.webViewLink||'https://drive.google.com/file/d/'+uploaded.id+'/view',coverImageUrl=input.mimeType.startsWith('image/')?'https://drive.google.com/thumbnail?id='+encodeURIComponent(uploaded.id)+'&sz=w1000':'';
 const record={title:input.title,category:input.category,description:'',driveUrl,coverImageUrl,active:true};
 const catalogue=input.catalogueId?await prisma.catalogue.update({where:{id:input.catalogueId},data:record}):await prisma.catalogue.create({data:record});
 res.status(input.catalogueId?200:201).json({catalogue,uploadedFile:{id:uploaded.id,name:uploaded.name,mimeType:uploaded.mimeType}});
}));

app.post('/api/admin/catalogues/upload', rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:true,legacyHeaders:false}), asyncRoute(async (req,res) => {
  const parsed = catalogueUploadSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({error:'Choose a category and a PDF, JPG, PNG or WebP file up to 10 MB.'});
  const input = parsed.data;
  const data = Buffer.from(input.dataBase64, 'base64');
  if (data.toString('base64').replace(/=+$/,'') !== input.dataBase64.replace(/=+$/,'') || !validateCatalogueFile(data,input.mimeType)) {
    return res.status(400).json({error:'The file content does not match its type, or the file exceeds the 10 MB limit.'});
  }
  const accessToken = await getGoogleDriveAccessToken(req.admin.sub);
  const safeName = input.fileName.replace(/[\\/\\0\\r\\n]/g,'_').slice(0,180);
  const boundary = 'ig-'+randomUUID();
  const metadata = JSON.stringify({name:safeName,mimeType:input.mimeType,description:'Interior Galaxy catalogue · '+input.category});
  const multipart = Buffer.concat([
    Buffer.from('--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+metadata+'\r\n--'+boundary+'\r\nContent-Type: '+input.mimeType+'\r\n\r\n'),
    data,
    Buffer.from('\r\n--'+boundary+'--')
  ]);
  const uploadResponse = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType,webViewLink', {
    method:'POST',
    headers:{Authorization:'Bearer '+accessToken,'Content-Type':'multipart/related; boundary='+boundary},
    body:multipart
  });
  const uploaded = await uploadResponse.json().catch(()=>({}));
  if (!uploadResponse.ok || !uploaded.id) {
    console.error('Google Drive catalogue upload failed:',uploadResponse.status,uploaded?.error?.message||'unknown error');
    return res.status(502).json({error:'Google Drive could not upload this file. Check the Drive connection and try again.'});
  }
  const permissionResponse = await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(uploaded.id)+'/permissions?supportsAllDrives=true', {
    method:'POST',
    headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json'},
    body:JSON.stringify({type:'anyone',role:'reader',allowFileDiscovery:false})
  });
  if (!permissionResponse.ok) {
    await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(uploaded.id),{method:'DELETE',headers:{Authorization:'Bearer '+accessToken}}).catch(()=>{});
    const permissionError = new Error('Google Drive uploaded the file but could not enable public viewer access. Check your Google Drive sharing policy and try again.');
    permissionError.status = 502;
    throw permissionError;
  }
  const driveUrl = uploaded.webViewLink || 'https://drive.google.com/file/d/'+uploaded.id+'/view';
  const coverImageUrl = input.mimeType.startsWith('image/') ? 'https://drive.google.com/thumbnail?id='+encodeURIComponent(uploaded.id)+'&sz=w1000' : '';
  const record = {title:input.title,category:input.category,description:'',driveUrl,coverImageUrl,active:true};
  const catalogue = input.catalogueId
    ? await prisma.catalogue.update({where:{id:input.catalogueId},data:record})
    : await prisma.catalogue.create({data:record});
  res.status(input.catalogueId?200:201).json({catalogue,uploadedFile:{id:uploaded.id,name:uploaded.name,mimeType:uploaded.mimeType}});
}));

app.get('/api/admin/catalogues', asyncRoute(async (_req,res) => res.json({catalogues:await prisma.catalogue.findMany({orderBy:{createdAt:'desc'}})})));
app.post('/api/admin/catalogues', asyncRoute(async (req,res) => {
  const p=catalogueSchema.safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid catalogue details',details:p.error.flatten()});
  const catalogue=await prisma.catalogue.create({data:p.data}); res.status(201).json({catalogue});
}));
app.patch('/api/admin/catalogues/:id', asyncRoute(async (req,res) => {
  const p=catalogueSchema.partial().safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid catalogue details'});
  const catalogue=await prisma.catalogue.update({where:{id:idSchema.parse(req.params.id)},data:p.data}); res.json({catalogue});
}));
app.delete('/api/admin/catalogues/:id', asyncRoute(async (req,res) => {
  await prisma.catalogue.update({where:{id:idSchema.parse(req.params.id)},data:{active:false}}); res.status(204).end();
}));
 
app.get('/api/admin/enquiries', asyncRoute(async (_req,res) => res.json({enquiries:await prisma.enquiry.findMany({orderBy:{createdAt:'desc'}})})));
app.patch('/api/admin/enquiries/:id/status', asyncRoute(async (req,res) => {
  const status=z.enum(['NEW','CONTACTED','QUOTED','CONVERTED','CLOSED']).safeParse(req.body.status);
  if(!status.success) return res.status(400).json({error:'Invalid enquiry status'});
  const enquiry=await prisma.enquiry.update({where:{id:idSchema.parse(req.params.id)},data:{status:status.data}}); res.json({enquiry});
}));
app.get('/api/admin/projects', asyncRoute(async (_req,res) => {
  const projects=await prisma.project.findMany({orderBy:{createdAt:'desc'}});
  res.json({projects:projects.map(projectForApi)});
}));
app.post('/api/admin/projects', asyncRoute(async (req,res) => {
  const p=projectSchema.safeParse(req.body);
  if(!p.success) return res.status(400).json({error:'Invalid project',details:p.error.flatten()});
  const images=p.data.imageUrls|| (p.data.imageUrl?[p.data.imageUrl]:[]);
  if(images.length<1||images.length>10)return res.status(400).json({error:'Add at least 1 and no more than 10 project images.'});
  const project=await prisma.project.create({data:projectForDatabase({...p.data,imageUrls:images})});
  res.status(201).json({project:projectForApi(project)});
}));
app.patch('/api/admin/projects/:id', asyncRoute(async (req,res) => {
  const p=projectSchema.partial().safeParse(req.body);
  if(!p.success) return res.status(400).json({error:'Invalid project',details:p.error.flatten()});
  if(p.data.imageUrls&&(p.data.imageUrls.length<1||p.data.imageUrls.length>10))return res.status(400).json({error:'Add at least 1 and no more than 10 project images.'});
  const project=await prisma.project.update({where:{id:idSchema.parse(req.params.id)},data:projectForDatabase(p.data)});
  res.json({project:projectForApi(project)});
}));
app.delete('/api/admin/projects/:id', asyncRoute(async (req,res) => { await prisma.project.delete({where:{id:idSchema.parse(req.params.id)}}); res.status(204).end(); }));

app.use((err,_req,res,_next) => {
  console.error(err);
  prisma.systemLog.create({data:{id:randomUUID(),level:'ERROR',source:'BACKEND_API',message:String(err?.message||'Server error').slice(0,600),details:String(err?.stack||'').slice(0,5000)}}).catch(logError=>console.error('Could not save system error log:',logError));
  if (err?.code === 'P2025') return res.status(404).json({error:'Record not found'});
  if (Number.isInteger(err?.status) && err.status >= 400 && err.status < 600) return res.status(err.status).json({error:err.message});
  res.status(500).json({error:'Server error'});
});
async function bootstrapAdmin() {
  const name = process.env.ADMIN_NAME?.trim();
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (!name || !email || !password || password.length < 12) {
    console.warn('Admin bootstrap skipped: set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters).');
    return;
  }
  const existing = await prisma.admin.findFirst({ orderBy: { createdAt: 'asc' } });
  if (process.env.ADMIN_SYNC_ON_START === 'true' && existing) {
    const passwordHash = await bcrypt.hash(password, 12);
    await prisma.admin.update({
      where: { id: existing.id },
      data: { name, email, passwordHash }
    });
    console.log('Administrator credentials synchronized from Render environment:', email);
    return;
  }
  if (existing) {
    console.log('Admin bootstrap skipped: an admin account already exists.');
    return;
  }
  const passwordHash = await bcrypt.hash(password, 12);
  await prisma.admin.create({ data: { name, email, passwordHash } });
  console.log('Initial admin account created:', email);
}

let server;
let shuttingDown=false;
async function shutdown(signal){ if(shuttingDown)return; shuttingDown=true; console.log(`${signal} received; closing Interior Galaxy API gracefully.`); const force=setTimeout(()=>process.exit(1),10000); force.unref(); if(server) await new Promise(resolve=>server.close(resolve)); await prisma.$disconnect().catch(error=>console.error('Database disconnect failed:',error)); clearTimeout(force); process.exit(0); }
process.on('SIGTERM',()=>shutdown('SIGTERM'));
process.on('SIGINT',()=>shutdown('SIGINT'));
process.on('unhandledRejection',reason=>{ console.error('Unhandled promise rejection:',reason); prisma.systemLog.create({data:{id:randomUUID(),level:'ERROR',source:'BACKEND_PROCESS',message:'Unhandled promise rejection',details:String(reason?.stack||reason||'').slice(0,5000)}}).catch(()=>{}); });
// Vercel imports the Express app as a serverless function. Keep the existing
// bootstrap + listener for Render and local Node deployments.
export default app;

if (!process.env.VERCEL) {
  bootstrapAdmin()
    .then(() => { server=app.listen(port, () => console.log(`INTERIOR GALAXY API listening on port ${port}`)); })
    .catch(error => { console.error('Backend startup failed:', error); process.exit(1); });
}
