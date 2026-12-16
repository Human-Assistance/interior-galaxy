import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { createHmac, timingSafeEqual } from 'node:crypto';

const prisma = new PrismaClient();
const app = express();
const port = Number(process.env.PORT || 4000);
const jwtSecret = process.env.JWT_SECRET || '';
if (process.env.NODE_ENV === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters in production');
}
if (!jwtSecret) console.warn('WARNING: Set JWT_SECRET in backend/.env before using admin login.');

app.use(helmet());
app.use(cors({ origin: (process.env.CORS_ORIGIN || 'http://localhost:5500').split(',').map(s => s.trim()) }));
app.use(express.json({ limit: '1mb' }));
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false }));

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const idSchema = z.string().min(1);
const auth = (req, res, next) => {
  const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try { req.admin = jwt.verify(token, jwtSecret); next(); }
  catch { return res.status(401).json({ error: 'Invalid or expired session' }); }
};
const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1).max(200) });
const productSchema = z.object({
  name:z.string().trim().min(2).max(120), description:z.string().max(4000).optional(),
  category:z.string().max(80).optional(), pricePaise:z.number().int().nonnegative(),
  imageUrl:z.string().url().optional().or(z.literal('')), stock:z.number().int().nonnegative().optional(),
  active:z.boolean().optional()
});
const enquirySchema = z.object({
  name:z.string().trim().min(2).max(120), email:z.string().email(), phone:z.string().max(30).optional(),
  service:z.string().trim().min(2).max(100), message:z.string().trim().min(5).max(5000)
});
const projectSchema = z.object({
  title:z.string().trim().min(2).max(160), clientName:z.string().max(120).optional(),
  description:z.string().max(5000).optional(), service:z.string().max(100).optional(),
  status:z.enum(['LEAD','PLANNING','IN_PROGRESS','ON_HOLD','COMPLETED','CANCELLED']).optional(),
  budgetPaise:z.number().int().nonnegative().optional()
});

app.get('/api/health', (_req,res) => res.json({ ok:true, service:'interior-galaxy-api' }));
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

// Public product catalogue
app.get('/api/products', asyncRoute(async (_req,res) => {
  const products = await prisma.product.findMany({ where:{ active:true }, orderBy:{ createdAt:'desc' } });
  res.json({ products });
}));
app.post('/api/enquiries', asyncRoute(async (req,res) => {
  const parsed = enquirySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error:'Please check the enquiry details', details:parsed.error.flatten() });
  const enquiry = await prisma.enquiry.create({ data:parsed.data });
  res.status(201).json({ enquiry:{ id:enquiry.id, status:enquiry.status } });
}));

// Admin-only operations
app.use('/api/admin', auth);
app.get('/api/admin/overview', asyncRoute(async (_req,res) => {
  const [products,orders,enquiries,projects,newEnquiries,pendingOrders] = await Promise.all([
    prisma.product.count(),prisma.order.count(),prisma.enquiry.count(),prisma.project.count(),
    prisma.enquiry.count({ where:{ status:'NEW' } }),prisma.order.count({ where:{ status:'PENDING' } })
  ]);
  res.json({ products,orders,enquiries,projects,newEnquiries,pendingOrders });
}));
app.get('/api/admin/products', asyncRoute(async (_req,res) => res.json({ products:await prisma.product.findMany({ orderBy:{ createdAt:'desc' } }) })));
app.post('/api/admin/products', asyncRoute(async (req,res) => {
  const p=productSchema.safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid product',details:p.error.flatten()});
  const product=await prisma.product.create({data:p.data}); res.status(201).json({product});
}));
app.patch('/api/admin/products/:id', asyncRoute(async (req,res) => {
  const p=productSchema.partial().safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid product'});
  const product=await prisma.product.update({where:{id:idSchema.parse(req.params.id)},data:p.data}); res.json({product});
}));
app.delete('/api/admin/products/:id', asyncRoute(async (req,res) => {
  await prisma.product.update({where:{id:idSchema.parse(req.params.id)},data:{active:false}}); res.status(204).end();
}));
app.get('/api/admin/orders', asyncRoute(async (_req,res) => res.json({orders:await prisma.order.findMany({include:{items:{include:{product:true}}},orderBy:{createdAt:'desc'}})})));
app.patch('/api/admin/orders/:id/status', asyncRoute(async (req,res) => {
  const status=z.enum(['PENDING','PAID','PROCESSING','SHIPPED','COMPLETED','CANCELLED','REFUNDED']).safeParse(req.body.status);
  if(!status.success) return res.status(400).json({error:'Invalid order status'});
  const order=await prisma.order.update({where:{id:idSchema.parse(req.params.id)},data:{status:status.data}}); res.json({order});
}));
app.get('/api/admin/enquiries', asyncRoute(async (_req,res) => res.json({enquiries:await prisma.enquiry.findMany({orderBy:{createdAt:'desc'}})})));
app.patch('/api/admin/enquiries/:id/status', asyncRoute(async (req,res) => {
  const status=z.enum(['NEW','CONTACTED','QUOTED','CONVERTED','CLOSED']).safeParse(req.body.status);
  if(!status.success) return res.status(400).json({error:'Invalid enquiry status'});
  const enquiry=await prisma.enquiry.update({where:{id:idSchema.parse(req.params.id)},data:{status:status.data}}); res.json({enquiry});
}));
app.get('/api/admin/projects', asyncRoute(async (_req,res) => res.json({projects:await prisma.project.findMany({orderBy:{createdAt:'desc'}})})));
app.post('/api/admin/projects', asyncRoute(async (req,res) => {
  const p=projectSchema.safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid project',details:p.error.flatten()});
  const project=await prisma.project.create({data:p.data}); res.status(201).json({project});
}));
app.patch('/api/admin/projects/:id', asyncRoute(async (req,res) => {
  const p=projectSchema.partial().safeParse(req.body); if(!p.success) return res.status(400).json({error:'Invalid project'});
  const project=await prisma.project.update({where:{id:idSchema.parse(req.params.id)},data:p.data}); res.json({project});
}));

// Razorpay order creation and signature verification. Checkout UI is a separate integration step.
app.post('/api/payments/razorpay/order', auth, asyncRoute(async (req,res) => {
  if(!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) return res.status(503).json({error:'Payment gateway is not configured'});
  const amount=z.number().int().positive().safeParse(req.body.amountPaise);
  if(!amount.success || amount.data < 100) return res.status(400).json({error:'Invalid payment amount'});
  const razorpay=new Razorpay({key_id:process.env.RAZORPAY_KEY_ID,key_secret:process.env.RAZORPAY_KEY_SECRET});
  const order=await razorpay.orders.create({amount:amount.data,currency:'INR',receipt:'ig_'+Date.now()});
  res.status(201).json({order,keyId:process.env.RAZORPAY_KEY_ID});
}));
app.post('/api/payments/razorpay/verify', auth, asyncRoute(async (req,res) => {
  const { razorpay_order_id,razorpay_payment_id,razorpay_signature }=req.body || {};
  if(!process.env.RAZORPAY_KEY_SECRET || ![razorpay_order_id,razorpay_payment_id,razorpay_signature].every(v=>typeof v==='string')) return res.status(400).json({error:'Invalid payment verification data'});
  const expected=createHmac('sha256',process.env.RAZORPAY_KEY_SECRET).update(razorpay_order_id+'|'+razorpay_payment_id).digest('hex');
  const a=Buffer.from(expected); const b=Buffer.from(razorpay_signature);
  if(a.length!==b.length || !timingSafeEqual(a,b)) return res.status(400).json({error:'Payment signature verification failed'});
  res.json({verified:true,razorpay_order_id,razorpay_payment_id});
}));

app.use((err,_req,res,_next) => {
  console.error(err);
  if (err?.code === 'P2025') return res.status(404).json({error:'Record not found'});
  res.status(500).json({error:'Server error'});
});
app.listen(port, () => console.log(`INTERIOR GALAXY API listening on port ${port}`));
