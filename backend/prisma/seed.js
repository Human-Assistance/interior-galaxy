import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();
try {
  const name=process.env.ADMIN_NAME;
  const email=process.env.ADMIN_EMAIL?.toLowerCase();
  const password=process.env.ADMIN_PASSWORD;
  if(!name || !email || !password || password.length < 12) {
    throw new Error('Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD (at least 12 characters) in backend/.env');
  }
  const passwordHash=await bcrypt.hash(password,12);
  await prisma.admin.upsert({
    where:{email},
    update:{name,passwordHash},
    create:{name,email,passwordHash}
  });
  console.log('Admin account created/updated:',email);
} finally { await prisma.$disconnect(); }
