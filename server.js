require('dotenv').config();
const express = require('express');
const session = require('express-session');
const SQLiteStore = require('connect-sqlite3')(session);
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const QRCode = require('qrcode');
const path = require('path');

const app = express();
const db = new Database(process.env.DB_PATH || 'creatorshelp.db');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, balance REAL NOT NULL DEFAULT 0, role TEXT NOT NULL DEFAULT 'user', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, service_id TEXT NOT NULL, service_name TEXT NOT NULL, target_link TEXT NOT NULL, quantity INTEGER NOT NULL, charge REAL NOT NULL, provider_order_id TEXT, status TEXT NOT NULL DEFAULT 'Pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id));
CREATE TABLE IF NOT EXISTS deposits (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, amount REAL NOT NULL, utr TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(user_id) REFERENCES users(id));
`);

const adminEmail = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD || '';
if (adminEmail && adminPassword && !db.prepare('SELECT id FROM users WHERE email=?').get(adminEmail)) {
  const hash = bcrypt.hashSync(adminPassword, 12);
  db.prepare('INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)').run('CreatorsHelp Admin', adminEmail, hash, 'admin');
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  store: new SQLiteStore({ db: 'sessions.sqlite', dir: '.' }),
  secret: process.env.SESSION_SECRET || 'development-only-change-me',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const orderLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false });
const requireAuth = (req,res,next) => req.session.user ? next() : res.status(401).json({error:'Please log in first.'});
const requireAdmin = (req,res,next) => req.session.user?.role === 'admin' ? next() : res.status(403).json({error:'Admin access required.'});
const clean = v => String(v ?? '').trim();

async function providerRequest(payload) {
  if (!process.env.SMMXPERT_API_KEY || process.env.SMMXPERT_API_KEY.includes('ADD_YOUR')) throw new Error('SMMXPERT API key is not configured by the site owner yet.');
  const url = process.env.SMMXPERT_API_URL || 'https://smmxpert.com/api/v2';
  const body = new URLSearchParams({ key: process.env.SMMXPERT_API_KEY, ...payload });
  const response = await fetch(url, { method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('SMM provider is temporarily unavailable.');
  const data = await response.json();
  if (data.error) throw new Error(String(data.error));
  return data;
}

app.get('/api/config', async (req,res) => {
  res.json({ brand:'CreatorsHelp', upiId:process.env.UPI_ID || 'etoruu@upi', upiName:process.env.UPI_NAME || 'CreatorsHelp', supportEmail:process.env.SUPPORT_EMAIL || 'creatorshelp.shop@gmail.com', user:req.session.user ? {id:req.session.user.id,name:req.session.user.name,email:req.session.user.email,role:req.session.user.role,balance:req.session.user.balance} : null });
});
app.post('/api/register', authLimiter, async (req,res) => {
  const name=clean(req.body.name), email=clean(req.body.email).toLowerCase(), password=String(req.body.password||'');
  if(name.length<2 || !/^\S+@\S+\.\S+$/.test(email) || password.length<8) return res.status(400).json({error:'Enter your name, a valid email and a password of at least 8 characters.'});
  try { const hash=await bcrypt.hash(password,12); const info=db.prepare('INSERT INTO users(name,email,password_hash) VALUES(?,?,?)').run(name,email,hash); req.session.user={id:info.lastInsertRowid,name,email,role:'user',balance:0}; res.json({ok:true}); }
  catch(e){res.status(409).json({error:'This email may already be registered.'});}
});
app.post('/api/login', authLimiter, async (req,res) => {
  const email=clean(req.body.email).toLowerCase(), password=String(req.body.password||'');
  const user=db.prepare('SELECT * FROM users WHERE email=?').get(email);
  if(!user || !(await bcrypt.compare(password,user.password_hash))) return res.status(401).json({error:'Incorrect email or password.'});
  req.session.user={id:user.id,name:user.name,email:user.email,role:user.role,balance:user.balance}; res.json({ok:true});
});
app.post('/api/logout', (req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/me', requireAuth, (req,res)=>{ const u=db.prepare('SELECT id,name,email,balance,role,created_at FROM users WHERE id=?').get(req.session.user.id); req.session.user.balance=u.balance; res.json(u); });
app.get('/api/services', requireAuth, async (req,res)=>{
  try { const services=await providerRequest({action:'services'}); res.json(Array.isArray(services)?services:[]); }
  catch(e){res.status(503).json({error:e.message,services:[]});}
});
app.post('/api/order', requireAuth, orderLimiter, async (req,res)=>{
  const serviceId=clean(req.body.service), link=clean(req.body.link), quantity=Number(req.body.quantity);
  if(!serviceId || !/^https?:\/\//i.test(link) || !Number.isInteger(quantity) || quantity<1 || quantity>1000000) return res.status(400).json({error:'Enter a service, valid https link and valid quantity.'});
  try {
    const services=await providerRequest({action:'services'});
    const service=services.find(s=>String(s.service)===serviceId);
    if(!service) return res.status(400).json({error:'Selected service was not found. Refresh services.'});
    const min=Number(service.min||1), max=Number(service.max||1000000), rate=Number(service.rate);
    if(quantity<min || quantity>max || !Number.isFinite(rate) || rate<0) return res.status(400).json({error:`Quantity must be between ${min} and ${max}.`});
    const charge=Number((quantity*rate/1000).toFixed(4));
    const user=db.prepare('SELECT balance FROM users WHERE id=?').get(req.session.user.id);
    if(user.balance<charge) return res.status(400).json({error:'Insufficient wallet balance. Add funds first.'});
    const result=await providerRequest({action:'add',service:serviceId,link,quantity:String(quantity)});
    if(!result.order) throw new Error('Provider did not return an order ID.');
    const tx=db.transaction(()=>{db.prepare('UPDATE users SET balance=balance-? WHERE id=?').run(charge,req.session.user.id); db.prepare('INSERT INTO orders(user_id,service_id,service_name,target_link,quantity,charge,provider_order_id,status) VALUES(?,?,?,?,?,?,?,?)').run(req.session.user.id,serviceId,service.name||'Service',link,quantity,charge,String(result.order),'Pending');});
    tx(); req.session.user.balance=user.balance-charge; res.json({ok:true,orderId:result.order,charge});
  } catch(e){res.status(502).json({error:e.message||'Could not place order.'});}
});
app.get('/api/orders', requireAuth, (req,res)=>res.json(db.prepare('SELECT id,service_name,target_link,quantity,charge,status,created_at FROM orders WHERE user_id=? ORDER BY id DESC LIMIT 100').all(req.session.user.id)));
app.post('/api/deposit', requireAuth, async (req,res)=>{
  const amount=Number(req.body.amount), utr=clean(req.body.utr);
  if(!Number.isFinite(amount)||amount<10||amount>100000||!/^[A-Za-z0-9-]{8,30}$/.test(utr)) return res.status(400).json({error:'Minimum deposit is ₹10. Enter a valid UTR/reference number.'});
  try{db.prepare('INSERT INTO deposits(user_id,amount,utr) VALUES(?,?,?)').run(req.session.user.id,amount,utr);res.json({ok:true,message:'Deposit request submitted. Balance will update after admin verifies the payment.'});}catch(e){res.status(400).json({error:'This UTR could not be submitted.'});}
});
app.get('/api/deposits', requireAuth, (req,res)=>res.json(db.prepare('SELECT id,amount,utr,status,created_at FROM deposits WHERE user_id=? ORDER BY id DESC').all(req.session.user.id)));
app.get('/api/upi-qr', async (req,res)=>{const upi=process.env.UPI_ID||'etoruu@upi', name=process.env.UPI_NAME||'CreatorsHelp', amount=Number(req.query.amount||0); if(amount<1||amount>100000)return res.status(400).json({error:'Invalid amount'}); const uri=`upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(name)}&am=${amount.toFixed(2)}&cu=INR`; res.json({uri,qr:await QRCode.toDataURL(uri,{width:280,margin:1})});});

app.get('/api/admin/summary',requireAuth,requireAdmin,(req,res)=>res.json({users:db.prepare('SELECT COUNT(*) n FROM users WHERE role="user"').get().n,orders:db.prepare('SELECT COUNT(*) n FROM orders').get().n,pendingDeposits:db.prepare('SELECT COUNT(*) n FROM deposits WHERE status="Pending"').get().n}));
app.get('/api/admin/deposits',requireAuth,requireAdmin,(req,res)=>res.json(db.prepare('SELECT d.*,u.name,u.email FROM deposits d JOIN users u ON u.id=d.user_id ORDER BY d.id DESC LIMIT 200').all()));
app.post('/api/admin/deposits/:id/approve',requireAuth,requireAdmin,(req,res)=>{const id=Number(req.params.id);const d=db.prepare('SELECT * FROM deposits WHERE id=? AND status="Pending"').get(id);if(!d)return res.status(404).json({error:'Pending deposit not found.'});db.transaction(()=>{db.prepare('UPDATE deposits SET status="Approved" WHERE id=?').run(id);db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(d.amount,d.user_id);})();res.json({ok:true});});
app.post('/api/admin/deposits/:id/reject',requireAuth,requireAdmin,(req,res)=>{const info=db.prepare('UPDATE deposits SET status="Rejected" WHERE id=? AND status="Pending"').run(Number(req.params.id));if(!info.changes)return res.status(404).json({error:'Pending deposit not found.'});res.json({ok:true});});
app.get('/api/admin/orders',requireAuth,requireAdmin,(req,res)=>res.json(db.prepare('SELECT o.*,u.email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id DESC LIMIT 200').all()));
app.get('/api/admin/users',requireAuth,requireAdmin,(req,res)=>res.json(db.prepare('SELECT id,name,email,balance,role,created_at FROM users ORDER BY id DESC LIMIT 200').all()));
app.post('/api/admin/users/:id/balance',requireAuth,requireAdmin,(req,res)=>{const amount=Number(req.body.amount);if(!Number.isFinite(amount)||Math.abs(amount)>100000)return res.status(400).json({error:'Invalid adjustment.'});const info=db.prepare('UPDATE users SET balance=balance+? WHERE id=?').run(amount,Number(req.params.id));if(!info.changes)return res.status(404).json({error:'User not found.'});res.json({ok:true});});
app.get('*',(req,res)=>res.sendFile(path.join(__dirname,'public','index.html')));
const port=Number(process.env.PORT||3000);app.listen(port,()=>console.log(`CreatorsHelp running on port ${port}`));
