require('dotenv').config();
const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const multer = require('multer');
const { Server } = require('socket.io');
const { initDb, db } = require('./db');
const { auth, admin } = require('./middleware/auth');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.CLIENT_URL || true } });

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: process.env.CLIENT_URL || true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/api/', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: true, legacyHeaders: false }));
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 40, standardHeaders: true, legacyHeaders: false,
  message: { success: false, message: 'Too many attempts. Please wait a few minutes and try again.' }
});

// Only the public/ folder and uploaded notes are served (server code and .env are NOT exposed)
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(PUBLIC_DIR));

const api = express.Router();
app.use('/api/v1', api);

/* ---------------------------------------------------------------- helpers */
const ok = (res, data, message = 'Success', status = 200) => res.status(status).json({ success: true, message, data });
const fail = (res, e) => res.status(e.status || 400).json({ success: false, message: e.message || 'Request failed' });
const httpErr = (status, message) => Object.assign(new Error(message), { status });
const wrap = fn => (req, res) =>
  Promise.resolve(fn(req, res)).catch(e => {
    if (!e.status) {
      console.error(e);
      if (e.code === 'ER_DUP_ENTRY') { e.status = 409; e.message = 'This item already exists.'; }
      else { e.status = 500; e.message = 'Server error. Check the terminal window for details.'; }
    }
    fail(res, e);
  });
const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const toId = v => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw httpErr(404, 'Not found.');
  return n;
};
const like = s => '%' + String(s).replace(/[\\%_]/g, '\\$&') + '%';
const parseList = v => {
  if (Array.isArray(v)) return v;
  try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; }
};
const cleanList = (v, maxItems = 20, maxLen = 40) =>
  (Array.isArray(v) ? v : []).map(x => clip(x, maxLen)).filter(Boolean).slice(0, maxItems);
const tokenFor = u => jwt.sign({ id: u.id, role: u.role }, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES_IN || '7d' });

const notify = async (userId, type, title, body) => {
  const id = await db.insert('INSERT INTO notifications (user_id, type, title, body) VALUES (?,?,?,?)', [userId, type, title, body]);
  io.to(String(userId)).emit('notification:new', { _id: id, userId, type, title, body, createdAt: new Date() });
};

/* ------------------------------------------------------ row -> JSON shapes
   The front-end (public/js/app.js) expects the same field names the old MongoDB API used
   (_id, uploaderId.name, hostId.name, participants[], answers[] ...), so we keep that format. */
const publicUser = u => ({
  id: u.id, _id: u.id, name: u.name, email: u.email, university: u.university, department: u.department,
  studyYear: u.study_year, interests: parseList(u.interests), bio: u.bio || '', avatar: u.avatar,
  role: u.role, points: u.points, createdAt: u.created_at
});
const adminUser = u => ({ ...publicUser(u), status: u.status });
const noteJson = (r, populated = false, withEmail = false) => ({
  _id: r.id, title: r.title, description: r.description, subject: r.subject, fileUrl: r.file_url,
  fileName: r.file_name, fileType: r.file_type, university: r.university,
  moderationStatus: r.moderation_status, downloads: r.downloads, createdAt: r.created_at,
  uploaderId: populated
    ? { _id: r.uploader_id, name: r.uploader_name, department: r.uploader_department, ...(withEmail ? { email: r.uploader_email } : {}) }
    : r.uploader_id
});
const goalJson = g => ({
  _id: g.id, userId: g.user_id, title: g.title, subject: g.subject, targetDate: g.target_date,
  progress: g.progress, status: g.status, createdAt: g.created_at
});
const contributionJson = (c, populated = false) => ({
  _id: c.id, type: c.type, referenceId: c.reference_id, verificationStatus: c.verification_status,
  verifiedBy: c.verified_by, verifiedAt: c.verified_at, points: c.points, createdAt: c.created_at,
  userId: populated ? { _id: c.user_id, name: c.user_name, email: c.user_email } : c.user_id
});

async function sessionsJson(rows) {
  const ids = rows.map(r => r.id);
  const parts = ids.length ? await db.query('SELECT session_id, user_id FROM session_participants WHERE session_id IN (?)', [ids]) : [];
  return rows.map(s => ({
    _id: s.id, title: s.title, description: s.description, subject: s.subject,
    hostId: { _id: s.host_id, name: s.host_name, department: s.host_department },
    dateTime: s.date_time, level: s.level, capacity: s.capacity, status: s.status, createdAt: s.created_at,
    participants: parts.filter(p => p.session_id === s.id).map(p => p.user_id)
  }));
}
const SESSION_SELECT = `SELECT s.*, u.name AS host_name, u.department AS host_department
  FROM learning_sessions s JOIN users u ON u.id = s.host_id`;

async function questionsJson(rows) {
  const ids = rows.map(r => r.id);
  const answers = ids.length
    ? await db.query(
        `SELECT a.*, u.name AS author_name FROM answers a JOIN users u ON u.id = a.author_id
         WHERE a.question_id IN (?) ORDER BY a.created_at ASC, a.id ASC`, [ids])
    : [];
  return rows.map(q => ({
    _id: q.id, title: q.title, body: q.body, subject: q.subject, tags: parseList(q.tags),
    authorId: { _id: q.author_id, name: q.author_name }, acceptedAnswerId: q.accepted_answer_id, createdAt: q.created_at,
    answers: answers.filter(a => a.question_id === q.id).map(a => ({
      _id: a.id, questionId: a.question_id, body: a.body, createdAt: a.created_at,
      authorId: { _id: a.author_id, name: a.author_name }
    }))
  }));
}

const helpJson = h => ({
  _id: h.id, title: h.title, description: h.description, subject: h.subject, helpType: h.help_type,
  requesterId: h.requester_name !== undefined ? { _id: h.requester_id, name: h.requester_name } : h.requester_id,
  helperId: h.helper_id, status: h.status, createdAt: h.created_at
});

const isParticipant = async (conversationId, userId) =>
  !!(await db.one('SELECT 1 AS x FROM conversation_participants WHERE conversation_id = ? AND user_id = ?', [conversationId, userId]));

/* ------------------------------------------------------------------ health */
api.get('/health', wrap(async (req, res) => {
  let database = 'disconnected';
  try { await db.ping(); database = 'connected'; } catch (e) { /* ignore */ }
  ok(res, { status: 'ok', database });
}));

/* ------------------------------------------------------------ auth & profile */
api.post('/auth/register', authLimiter, wrap(async (req, res) => {
  const name = clip(req.body.name, 120);
  const email = clip(req.body.email, 190).toLowerCase();
  const password = String(req.body.password || '');
  if (!name || !email || password.length < 8)
    throw httpErr(422, 'Name, email and password (at least 8 characters) are required.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpErr(422, 'Enter a valid email address.');
  if (password.length > 72) throw httpErr(422, 'Password must be 72 characters or fewer.');
  if (await db.one('SELECT id FROM users WHERE email = ?', [email])) throw httpErr(409, 'This email is already registered.');
  const id = await db.insert(
    `INSERT INTO users (name, email, password_hash, university, department, study_year, interests)
     VALUES (?,?,?,?,?,?,?)`,
    [name, email, await bcrypt.hash(password, 12), clip(req.body.university, 190), clip(req.body.department, 190),
     clip(req.body.studyYear, 40), JSON.stringify(cleanList(req.body.interests))]
  );
  const u = await db.one('SELECT * FROM users WHERE id = ?', [id]);
  ok(res, { token: tokenFor(u), user: publicUser(u) }, 'Account created', 201);
}));

api.post('/auth/login', authLimiter, wrap(async (req, res) => {
  const email = clip(req.body.email, 190).toLowerCase();
  const u = await db.one('SELECT * FROM users WHERE email = ?', [email]);
  if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash)))
    throw httpErr(401, 'Incorrect email or password.');
  if (u.status !== 'active') throw httpErr(403, 'Your account is suspended. Contact support.');
  ok(res, { token: tokenFor(u), user: publicUser(u) });
}));

/* ---------------------------------------------- forgot password (OTP by email) */
const OTP_TTL_MS = (+process.env.OTP_EXPIRES_MIN || 10) * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RESEND_MS = 60 * 1000;
const hashOtp = (userId, otp) =>
  crypto.createHmac('sha256', process.env.JWT_SECRET).update(`${userId}:${otp}`).digest('hex');

let mailer = null;
function getMailer() {
  if (mailer !== null) return mailer || null;
  if (!process.env.SMTP_HOST) { mailer = false; return null; }
  try {
    mailer = require('nodemailer').createTransport({
      host: process.env.SMTP_HOST,
      port: +(process.env.SMTP_PORT || 587),
      secure: +(process.env.SMTP_PORT || 587) === 465,
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
    });
  } catch (e) { console.error('nodemailer not installed. Run: npm install'); mailer = false; }
  return mailer || null;
}
async function sendOtpEmail(to, name, otp) {
  const m = getMailer();
  const mins = Math.round(OTP_TTL_MS / 60000);
  if (!m) {
    console.log(`\n🔑 [DEV] Password reset OTP for ${to}: ${otp} (valid ${mins} min) — SMTP not configured, so it is shown here.\n`);
    return;
  }
  await m.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to,
    subject: 'Your EduShare password reset code',
    text: `Hi ${name},\n\nYour EduShare password reset code is: ${otp}\nIt expires in ${mins} minutes. If you did not request this, you can ignore this email.`,
    html: `<div style="font-family:Arial,sans-serif;max-width:420px"><h2 style="color:#5946cb">EduShare</h2><p>Hi ${String(name).replace(/[<>&]/g, '')},</p><p>Your password reset code is:</p><p style="font-size:30px;font-weight:700;letter-spacing:8px;margin:14px 0">${otp}</p><p>It expires in ${mins} minutes. If you did not request this, you can ignore this email.</p></div>`
  });
}

api.post('/auth/forgot-password', authLimiter, wrap(async (req, res) => {
  const email = clip(req.body.email, 190).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpErr(422, 'Enter a valid email address.');
  const generic = 'If this email is registered, a 6-digit OTP has been sent.';
  const u = await db.one('SELECT * FROM users WHERE email = ?', [email]);
  if (!u || u.status !== 'active') return ok(res, {}, generic);
  const prev = await db.one('SELECT created_at FROM password_resets WHERE user_id = ?', [u.id]);
  if (prev && Date.now() - new Date(prev.created_at).getTime() < OTP_RESEND_MS)
    throw httpErr(429, 'Please wait a minute before requesting a new OTP.');
  const otp = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await db.run('DELETE FROM password_resets WHERE user_id = ?', [u.id]);
  await db.run('INSERT INTO password_resets (user_id, otp_hash, expires_at, created_at) VALUES (?,?,?,?)',
    [u.id, hashOtp(u.id, otp), new Date(Date.now() + OTP_TTL_MS), new Date()]);
  try { await sendOtpEmail(u.email, u.name, otp); }
  catch (e) {
    console.error('Could not send OTP email:', e.message);
    await db.run('DELETE FROM password_resets WHERE user_id = ?', [u.id]);
    throw httpErr(500, 'Could not send the OTP email. Please try again later.');
  }
  ok(res, {}, generic);
}));

api.post('/auth/reset-password', authLimiter, wrap(async (req, res) => {
  const email = clip(req.body.email, 190).toLowerCase();
  const otp = String(req.body.otp || '').trim();
  const password = String(req.body.password || '');
  if (!/^\d{6}$/.test(otp)) throw httpErr(422, 'Enter the 6-digit OTP.');
  if (password.length < 8) throw httpErr(422, 'New password must be at least 8 characters.');
  if (password.length > 72) throw httpErr(422, 'Password must be 72 characters or fewer.');
  const bad = httpErr(400, 'Invalid or expired OTP.');
  const u = await db.one('SELECT * FROM users WHERE email = ?', [email]);
  if (!u) throw bad;
  const r = await db.one('SELECT * FROM password_resets WHERE user_id = ?', [u.id]);
  if (!r || new Date(r.expires_at).getTime() < Date.now() || r.attempts >= OTP_MAX_ATTEMPTS) {
    if (r) await db.run('DELETE FROM password_resets WHERE user_id = ?', [u.id]);
    throw bad;
  }
  const a = Buffer.from(hashOtp(u.id, otp)), b = Buffer.from(r.otp_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    await db.run('UPDATE password_resets SET attempts = attempts + 1 WHERE user_id = ?', [u.id]);
    throw httpErr(400, 'Incorrect OTP. Please check the code and try again.');
  }
  await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(password, 12), u.id]);
  await db.run('DELETE FROM password_resets WHERE user_id = ?', [u.id]);
  ok(res, {}, 'Password changed. You can now log in.');
}));

api.post('/auth/logout', auth, (req, res) => ok(res, {}, 'Signed out. Remove the token from this browser.'));
api.get('/auth/me', auth, (req, res) => ok(res, publicUser(req.user)));
api.get('/users/me', auth, (req, res) => ok(res, publicUser(req.user)));

api.patch('/users/me', auth, wrap(async (req, res) => {
  const b = req.body, sets = [], vals = [];
  const put = (col, v) => { sets.push(`${col} = ?`); vals.push(v); };
  if (b.name !== undefined) { const n = clip(b.name, 120); if (!n) throw httpErr(422, 'Name cannot be empty.'); put('name', n); }
  if (b.university !== undefined) put('university', clip(b.university, 190));
  if (b.department !== undefined) put('department', clip(b.department, 190));
  if (b.studyYear !== undefined) put('study_year', clip(b.studyYear, 40));
  if (b.interests !== undefined) put('interests', JSON.stringify(cleanList(b.interests)));
  if (b.bio !== undefined) put('bio', clip(b.bio, 2000));
  if (b.avatar !== undefined) put('avatar', clip(b.avatar, 500));
  if (sets.length) await db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...vals, req.user.id]);
  const u = await db.one('SELECT * FROM users WHERE id = ?', [req.user.id]);
  ok(res, publicUser(u), 'Profile updated');
}));

api.get('/users/:id', auth, wrap(async (req, res) => {
  const u = await db.one('SELECT * FROM users WHERE id = ?', [toId(req.params.id)]);
  if (!u) throw httpErr(404, 'Student not found.');
  ok(res, publicUser(u));
}));

/* ------------------------------------------- secure local upload (PDF/DOC/PPT) */
const ALLOWED_EXT = ['.pdf', '.doc', '.docx', '.ppt', '.pptx'];
const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) =>
      cb(null, Date.now() + '-' + Math.random().toString(36).slice(2, 9) + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: (+(process.env.MAX_UPLOAD_MB || 10)) * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const okExt = ALLOWED_EXT.includes(path.extname(file.originalname).toLowerCase());
    cb(okExt ? null : new Error('Only PDF, DOC, DOCX, PPT and PPTX files are allowed.'), okExt);
  }
});
api.post('/uploads/note', auth, (req, res) =>
  upload.single('file')(req, res, err => {
    if (err) return res.status(400).json({ success: false, message: err.message });
    if (!req.file) return res.status(400).json({ success: false, message: 'Choose a file.' });
    ok(res, {
      fileUrl: `/uploads/${req.file.filename}`,
      fileName: clip(req.file.originalname, 255),
      fileType: path.extname(req.file.originalname).slice(1).toLowerCase()
    }, 'File uploaded', 201);
  }));

/* ------------------------------------------------------------------- notes */
const NOTE_SELECT = `SELECT n.*, u.name AS uploader_name, u.department AS uploader_department, u.email AS uploader_email
  FROM notes n JOIN users u ON u.id = n.uploader_id`;

api.get('/notes', auth, wrap(async (req, res) => {
  const where = ["n.moderation_status = 'approved'"], vals = [];
  if (req.query.subject && req.query.subject !== 'All') { where.push('n.subject = ?'); vals.push(String(req.query.subject)); }
  if (req.query.search) {
    where.push('(n.title LIKE ? OR n.description LIKE ? OR n.subject LIKE ?)');
    const s = like(req.query.search); vals.push(s, s, s);
  }
  const page = Math.max(1, +req.query.page || 1), limit = 20;
  const rows = await db.query(`${NOTE_SELECT} WHERE ${where.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`,
    [...vals, limit, (page - 1) * limit]);
  ok(res, { items: rows.map(r => noteJson(r, true)), page, limit });
}));

api.post('/notes', auth, wrap(async (req, res) => {
  const title = clip(req.body.title, 255), subject = clip(req.body.subject, 190), fileUrl = clip(req.body.fileUrl, 500);
  if (!title || !subject || !fileUrl) throw httpErr(422, 'Title, subject and file URL are required.');
  if (!/^\/uploads\/[A-Za-z0-9._-]+$/.test(fileUrl)) throw httpErr(422, 'Upload the file first, then submit the note.');
  const result = await db.transaction(async tx => {
    const noteId = await tx.insert(
      `INSERT INTO notes (title, description, subject, file_url, file_name, file_type, uploader_id, university)
       VALUES (?,?,?,?,?,?,?,?)`,
      [title, clip(req.body.description, 5000), subject, fileUrl, clip(req.body.fileName, 255),
       clip(req.body.fileType, 20), req.user.id, req.user.university]);
    const cid = await tx.insert('INSERT INTO contributions (user_id, type, reference_id) VALUES (?,?,?)', [req.user.id, 'note', noteId]);
    return { noteId, cid };
  });
  const note = await db.one(`${NOTE_SELECT} WHERE n.id = ?`, [result.noteId]);
  const c = await db.one('SELECT * FROM contributions WHERE id = ?', [result.cid]);
  ok(res, { note: noteJson(note), contribution: contributionJson(c) }, 'Note submitted for admin review', 201);
}));

api.get('/notes/mine', auth, wrap(async (req, res) => {
  const rows = await db.query(`${NOTE_SELECT} WHERE n.uploader_id = ? ORDER BY n.created_at DESC, n.id DESC`, [req.user.id]);
  ok(res, rows.map(r => noteJson(r)));
}));

const createReport = async (reporterId, contentType, contentId, reason) =>
  db.insert('INSERT INTO reports (reporter_id, content_type, content_id, reason) VALUES (?,?,?,?)',
    [reporterId, clip(contentType, 40), contentId, clip(reason, 500)]);

api.post('/notes/:id/report', auth, wrap(async (req, res) => {
  const id = toId(req.params.id);
  if (!(await db.one('SELECT id FROM notes WHERE id = ?', [id]))) throw httpErr(404, 'Note not found.');
  await createReport(req.user.id, 'note', id, req.body.reason || 'Inappropriate content');
  ok(res, {}, 'Report submitted', 201);
}));

/* ---------------------------------------------------------------- sessions */
api.get('/sessions', auth, wrap(async (req, res) => {
  const where = ["s.status = 'open'"], vals = [];
  if (req.query.subject && req.query.subject !== 'All subjects') { where.push('s.subject = ?'); vals.push(String(req.query.subject)); }
  if (req.query.search) { where.push('s.title LIKE ?'); vals.push(like(req.query.search)); }
  const rows = await db.query(`${SESSION_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.date_time ASC`, vals);
  ok(res, await sessionsJson(rows));
}));

api.post('/sessions', auth, wrap(async (req, res) => {
  const title = clip(req.body.title, 255), subject = clip(req.body.subject, 190);
  const when = new Date(req.body.dateTime);
  if (!title || !subject || !req.body.dateTime || isNaN(when) || when <= new Date())
    throw httpErr(422, 'Enter a title, subject and a future date/time.');
  const capacity = Math.min(100, Math.max(2, +req.body.capacity || 10));
  const id = await db.transaction(async tx => {
    const sid = await tx.insert(
      `INSERT INTO learning_sessions (title, description, subject, host_id, date_time, level, capacity) VALUES (?,?,?,?,?,?,?)`,
      [title, clip(req.body.description, 5000), subject, req.user.id, when, clip(req.body.level, 40), capacity]);
    await tx.insert('INSERT INTO session_participants (session_id, user_id) VALUES (?,?)', [sid, req.user.id]);
    await tx.insert('INSERT INTO contributions (user_id, type, reference_id) VALUES (?,?,?)', [req.user.id, 'session', sid]);
    return sid;
  });
  const [s] = await sessionsJson(await db.query(`${SESSION_SELECT} WHERE s.id = ?`, [id]));
  ok(res, s, 'Session created', 201);
}));

api.post('/sessions/:id/requests', auth, wrap(async (req, res) => {
  const id = toId(req.params.id);
  const s = await db.transaction(async tx => {
    const row = await tx.one('SELECT * FROM learning_sessions WHERE id = ? FOR UPDATE', [id]);
    if (!row || row.status !== 'open') throw httpErr(404, 'Session is not available.');
    if (await tx.one('SELECT 1 AS x FROM session_participants WHERE session_id = ? AND user_id = ?', [id, req.user.id]))
      throw httpErr(400, 'You already joined this session.');
    const { c } = await tx.one('SELECT COUNT(*) AS c FROM session_participants WHERE session_id = ?', [id]);
    if (Number(c) >= row.capacity) throw httpErr(400, 'This session is full.');
    await tx.insert('INSERT INTO session_participants (session_id, user_id) VALUES (?,?)', [id, req.user.id]);
    return row;
  });
  if (s.host_id !== req.user.id) await notify(s.host_id, 'session_join', 'New participant', `${req.user.name} joined ${s.title}.`);
  const [out] = await sessionsJson(await db.query(`${SESSION_SELECT} WHERE s.id = ?`, [id]));
  ok(res, out, 'You joined the session');
}));

api.patch('/sessions/:id', auth, wrap(async (req, res) => {
  const id = toId(req.params.id);
  const s = await db.one('SELECT * FROM learning_sessions WHERE id = ?', [id]);
  if (!s) throw httpErr(404, 'Session not found.');
  if (s.host_id !== req.user.id && req.user.role !== 'admin') throw httpErr(403, 'Not allowed.');
  if (req.body.status && !['open', 'cancelled', 'completed'].includes(req.body.status)) throw httpErr(422, 'Invalid status.');
  if (req.body.status) await db.run('UPDATE learning_sessions SET status = ? WHERE id = ?', [req.body.status, id]);
  if (req.body.title) await db.run('UPDATE learning_sessions SET title = ? WHERE id = ?', [clip(req.body.title, 255), id]);
  const [out] = await sessionsJson(await db.query(`${SESSION_SELECT} WHERE s.id = ?`, [id]));
  ok(res, out);
}));

/* ------------------------------------------------------ questions & answers */
api.get('/questions', auth, wrap(async (req, res) => {
  const where = ['1=1'], vals = [];
  if (req.query.subject && req.query.subject !== 'All questions') { where.push('q.subject = ?'); vals.push(String(req.query.subject)); }
  if (req.query.search) { where.push('(q.title LIKE ? OR q.body LIKE ?)'); const s = like(req.query.search); vals.push(s, s); }
  const rows = await db.query(
    `SELECT q.*, u.name AS author_name FROM questions q JOIN users u ON u.id = q.author_id
     WHERE ${where.join(' AND ')} ORDER BY q.created_at DESC, q.id DESC`, vals);
  ok(res, await questionsJson(rows));
}));

api.post('/questions', auth, wrap(async (req, res) => {
  const title = clip(req.body.title, 255), body = clip(req.body.body, 10000), subject = clip(req.body.subject, 190);
  if (!title || !body || !subject) throw httpErr(422, 'Title, question and subject are required.');
  const id = await db.insert('INSERT INTO questions (title, body, subject, tags, author_id) VALUES (?,?,?,?,?)',
    [title, body, subject, JSON.stringify(cleanList(req.body.tags)), req.user.id]);
  const [q] = await questionsJson(await db.query(
    'SELECT q.*, u.name AS author_name FROM questions q JOIN users u ON u.id = q.author_id WHERE q.id = ?', [id]));
  ok(res, q, 'Question posted', 201);
}));

api.post('/questions/:id/answers', auth, wrap(async (req, res) => {
  const qid = toId(req.params.id);
  const body = clip(req.body.body, 10000);
  if (!body) throw httpErr(422, 'Answer cannot be empty.');
  const q = await db.one('SELECT * FROM questions WHERE id = ?', [qid]);
  if (!q) throw httpErr(404, 'Question not found.');
  const aid = await db.transaction(async tx => {
    const id = await tx.insert('INSERT INTO answers (question_id, body, author_id) VALUES (?,?,?)', [qid, body, req.user.id]);
    await tx.insert('INSERT INTO contributions (user_id, type, reference_id) VALUES (?,?,?)', [req.user.id, 'answer', id]);
    return id;
  });
  if (q.author_id !== req.user.id) await notify(q.author_id, 'answer', 'New answer', `${req.user.name} answered your question.`);
  const a = await db.one('SELECT * FROM answers WHERE id = ?', [aid]);
  ok(res, { _id: a.id, questionId: a.question_id, body: a.body, authorId: a.author_id, createdAt: a.created_at }, 'Answer posted', 201);
}));

api.patch('/answers/:id/accept', auth, wrap(async (req, res) => {
  const a = await db.one(
    'SELECT a.*, q.author_id AS question_author FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.id = ?',
    [toId(req.params.id)]);
  if (!a) throw httpErr(404, 'Answer not found.');
  if (a.question_author !== req.user.id) throw httpErr(403, 'Only the question author can accept an answer.');
  await db.run('UPDATE questions SET accepted_answer_id = ? WHERE id = ?', [a.id, a.question_id]);
  ok(res, { _id: a.id, questionId: a.question_id, body: a.body, authorId: a.author_id }, 'Best answer accepted');
}));

/* ----------------------------------------------------------- help requests */
const HELP_SELECT = 'SELECT h.*, u.name AS requester_name FROM help_requests h JOIN users u ON u.id = h.requester_id';

api.get('/help-requests', auth, wrap(async (req, res) => {
  const rows = await db.query(`${HELP_SELECT} WHERE h.status <> 'closed' ORDER BY h.created_at DESC, h.id DESC`);
  ok(res, rows.map(helpJson));
}));

api.post('/help-requests', auth, wrap(async (req, res) => {
  const title = clip(req.body.title, 255), description = clip(req.body.description, 10000), subject = clip(req.body.subject, 190);
  if (!title || !description || !subject) throw httpErr(422, 'Title, description and subject are required.');
  const id = await db.insert(
    'INSERT INTO help_requests (title, description, subject, help_type, requester_id) VALUES (?,?,?,?,?)',
    [title, description, subject, clip(req.body.helpType, 80), req.user.id]);
  ok(res, helpJson(await db.one(`${HELP_SELECT} WHERE h.id = ?`, [id])), 'Help request created', 201);
}));

api.post('/help-requests/:id/offer-help', auth, wrap(async (req, res) => {
  const id = toId(req.params.id);
  const h = await db.one('SELECT * FROM help_requests WHERE id = ?', [id]);
  if (!h || h.status !== 'open') throw httpErr(400, 'Request is not open.');
  if (h.requester_id === req.user.id) throw httpErr(400, 'You cannot help your own request.');
  const r = await db.run("UPDATE help_requests SET helper_id = ?, status = 'assigned' WHERE id = ? AND status = 'open'", [req.user.id, id]);
  if (!r.affectedRows) throw httpErr(400, 'Request is not open.');
  await notify(h.requester_id, 'help', 'Someone offered help', `${req.user.name} offered to help with ${h.title}.`);
  ok(res, helpJson(await db.one(`${HELP_SELECT} WHERE h.id = ?`, [id])), 'Offer sent');
}));

/* ------------------------------------------ study partners & conversations */
api.get('/partners', auth, wrap(async (req, res) => {
  const where = ["id <> ?", "status = 'active'", "role = 'student'"], vals = [req.user.id];
  if (req.query.search) {
    where.push('(name LIKE ? OR department LIKE ? OR interests LIKE ?)');
    const s = like(req.query.search); vals.push(s, s, s);
  }
  const rows = await db.query(
    `SELECT id, name, university, department, study_year, interests, bio, points FROM users
     WHERE ${where.join(' AND ')} ORDER BY name ASC LIMIT 50`, vals);
  ok(res, rows.map(u => ({
    _id: u.id, id: u.id, name: u.name, university: u.university, department: u.department,
    studyYear: u.study_year, interests: parseList(u.interests), bio: u.bio || '', points: u.points
  })));
}));

api.post('/partner-requests', auth, wrap(async (req, res) => {
  const receiverId = toId(req.body.receiverId);
  if (receiverId === req.user.id) throw httpErr(400, 'Choose another student.');
  if (!(await db.one("SELECT id FROM users WHERE id = ? AND status = 'active'", [receiverId]))) throw httpErr(404, 'Student not found.');
  if (await db.one(
    'SELECT id FROM partner_requests WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)',
    [req.user.id, receiverId, receiverId, req.user.id])) throw httpErr(400, 'A connection request already exists.');
  const id = await db.insert('INSERT INTO partner_requests (sender_id, receiver_id) VALUES (?,?)', [req.user.id, receiverId]);
  await notify(receiverId, 'partner', 'Study partner request', `${req.user.name} wants to connect with you.`);
  ok(res, { _id: id, senderId: req.user.id, receiverId, status: 'pending' }, 'Request sent', 201);
}));

api.get('/partner-requests', auth, wrap(async (req, res) => {
  const rows = await db.query(
    `SELECT p.*, s.name AS sender_name, s.department AS sender_department, r.name AS receiver_name, r.department AS receiver_department
     FROM partner_requests p JOIN users s ON s.id = p.sender_id JOIN users r ON r.id = p.receiver_id
     WHERE p.sender_id = ? OR p.receiver_id = ? ORDER BY p.created_at DESC`, [req.user.id, req.user.id]);
  ok(res, rows.map(p => ({
    _id: p.id, status: p.status, createdAt: p.created_at,
    senderId: { _id: p.sender_id, name: p.sender_name, department: p.sender_department },
    receiverId: { _id: p.receiver_id, name: p.receiver_name, department: p.receiver_department }
  })));
}));

api.patch('/partner-requests/:id', auth, wrap(async (req, res) => {
  const p = await db.one('SELECT * FROM partner_requests WHERE id = ?', [toId(req.params.id)]);
  if (!p || p.receiver_id !== req.user.id) throw httpErr(404, 'Request not found or not yours.');
  if (!['accepted', 'rejected'].includes(req.body.status)) throw httpErr(400, 'Invalid decision.');
  if (p.status !== 'pending') throw httpErr(400, 'This request was already answered.');
  await db.run('UPDATE partner_requests SET status = ? WHERE id = ?', [req.body.status, p.id]);
  if (req.body.status === 'accepted') {
    const existing = await db.one(
      `SELECT a.conversation_id AS id FROM conversation_participants a
       JOIN conversation_participants b ON b.conversation_id = a.conversation_id
       WHERE a.user_id = ? AND b.user_id = ? LIMIT 1`, [p.sender_id, p.receiver_id]);
    if (!existing) {
      await db.transaction(async tx => {
        const cid = await tx.insert('INSERT INTO conversations () VALUES ()');
        await tx.insert('INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?,?)', [cid, p.sender_id]);
        await tx.insert('INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?,?)', [cid, p.receiver_id]);
      });
    }
  }
  await notify(p.sender_id, 'partner', `Request ${req.body.status}`, `${req.user.name} ${req.body.status} your request.`);
  ok(res, { _id: p.id, senderId: p.sender_id, receiverId: p.receiver_id, status: req.body.status });
}));

api.get('/conversations', auth, wrap(async (req, res) => {
  const mine = await db.query('SELECT conversation_id FROM conversation_participants WHERE user_id = ?', [req.user.id]);
  const ids = mine.map(r => r.conversation_id);
  if (!ids.length) return ok(res, []);
  const convs = await db.query('SELECT * FROM conversations WHERE id IN (?) ORDER BY id DESC', [ids]);
  const people = await db.query(
    `SELECT cp.conversation_id, u.id, u.name, u.avatar FROM conversation_participants cp
     JOIN users u ON u.id = cp.user_id WHERE cp.conversation_id IN (?)`, [ids]);
  ok(res, convs.map(c => ({
    _id: c.id, createdAt: c.created_at,
    participantIds: people.filter(p => p.conversation_id === c.id).map(p => ({ _id: p.id, name: p.name, avatar: p.avatar }))
  })));
}));

const messageJson = m => ({
  _id: m.id, conversationId: m.conversation_id, body: m.body, readAt: m.read_at, createdAt: m.created_at,
  senderId: { _id: m.sender_id, name: m.sender_name }
});

api.get('/conversations/:id/messages', auth, wrap(async (req, res) => {
  const cid = toId(req.params.id);
  if (!(await isParticipant(cid, req.user.id))) throw httpErr(403, 'Conversation unavailable.');
  const rows = await db.query(
    `SELECT * FROM (
       SELECT m.*, u.name AS sender_name FROM messages m JOIN users u ON u.id = m.sender_id
       WHERE m.conversation_id = ? ORDER BY m.id DESC LIMIT 200
     ) t ORDER BY t.id ASC`, [cid]);
  ok(res, rows.map(messageJson));
}));

async function saveMessage(conversationId, user, text) {
  const body = String(text || '').trim().slice(0, 3000);
  if (!body) throw httpErr(400, 'Message cannot be empty.');
  const id = await db.insert('INSERT INTO messages (conversation_id, sender_id, body) VALUES (?,?,?)', [conversationId, user.id, body]);
  const msg = messageJson({ id, conversation_id: conversationId, sender_id: user.id, sender_name: user.name, body, read_at: null, created_at: new Date() });
  io.to(String(conversationId)).emit('message:new', msg);
  return msg;
}

api.post('/conversations/:id/messages', auth, wrap(async (req, res) => {
  const cid = toId(req.params.id);
  if (!(await isParticipant(cid, req.user.id))) throw httpErr(403, 'Conversation unavailable.');
  ok(res, await saveMessage(cid, req.user, req.body.body), 'Message sent', 201);
}));

/* ---------------------------------- goals, rewards, leaderboard, notifications */
api.get('/goals', auth, wrap(async (req, res) => {
  ok(res, (await db.query('SELECT * FROM learning_goals WHERE user_id = ? ORDER BY created_at DESC, id DESC', [req.user.id])).map(goalJson));
}));

api.post('/goals', auth, wrap(async (req, res) => {
  const title = clip(req.body.title, 255);
  if (!title) throw httpErr(400, 'Goal title is required.');
  let target = null;
  if (req.body.targetDate) {
    const d = new Date(req.body.targetDate);
    if (isNaN(d)) throw httpErr(422, 'Enter a valid target date.');
    target = d.toISOString().slice(0, 10);
  }
  const id = await db.insert('INSERT INTO learning_goals (user_id, title, subject, target_date) VALUES (?,?,?,?)',
    [req.user.id, title, clip(req.body.subject, 190), target]);
  ok(res, goalJson(await db.one('SELECT * FROM learning_goals WHERE id = ?', [id])), 'Goal created', 201);
}));

api.patch('/goals/:id', auth, wrap(async (req, res) => {
  const g = await db.one('SELECT * FROM learning_goals WHERE id = ? AND user_id = ?', [toId(req.params.id), req.user.id]);
  if (!g) throw httpErr(404, 'Goal not found.');
  let progress = g.progress;
  if (req.body.progress !== undefined) progress = Math.max(0, Math.min(100, Math.round(+req.body.progress) || 0));
  await db.run('UPDATE learning_goals SET progress = ?, status = ? WHERE id = ?', [progress, progress === 100 ? 'completed' : 'active', g.id]);
  ok(res, goalJson(await db.one('SELECT * FROM learning_goals WHERE id = ?', [g.id])));
}));

api.get('/progress/summary', auth, wrap(async (req, res) => {
  const goals = await db.query('SELECT progress, status FROM learning_goals WHERE user_id = ?', [req.user.id]);
  ok(res, {
    totalGoals: goals.length,
    completedGoals: goals.filter(g => g.status === 'completed').length,
    averageProgress: goals.length ? Math.round(goals.reduce((a, g) => a + g.progress, 0) / goals.length) : 0
  });
}));

api.get('/rewards/me', auth, wrap(async (req, res) => {
  const rows = await db.query(
    "SELECT * FROM contributions WHERE user_id = ? AND verification_status = 'approved' ORDER BY created_at DESC", [req.user.id]);
  ok(res, { points: req.user.points, contributions: rows.map(c => contributionJson(c)) });
}));

api.get('/leaderboard', auth, wrap(async (req, res) => {
  const rows = await db.query(
    "SELECT id, name, department, points FROM users WHERE status = 'active' AND role = 'student' ORDER BY points DESC, id ASC LIMIT 50");
  ok(res, rows.map(u => ({ _id: u.id, name: u.name, department: u.department, points: u.points })));
}));

const notifJson = n => ({ _id: n.id, userId: n.user_id, type: n.type, title: n.title, body: n.body, readAt: n.read_at, createdAt: n.created_at });
api.get('/notifications', auth, wrap(async (req, res) => {
  ok(res, (await db.query('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50', [req.user.id])).map(notifJson));
}));
api.patch('/notifications/:id/read', auth, wrap(async (req, res) => {
  const id = toId(req.params.id);
  await db.run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ?', [new Date(), id, req.user.id]);
  const n = await db.one('SELECT * FROM notifications WHERE id = ? AND user_id = ?', [id, req.user.id]);
  if (!n) throw httpErr(404, 'Notification not found.');
  ok(res, notifJson(n));
}));

api.post('/reports', auth, wrap(async (req, res) => {
  const { contentType, contentId, reason } = req.body;
  if (!contentType || !contentId || !reason) throw httpErr(400, 'Content type, ID and reason are required.');
  const id = await createReport(req.user.id, contentType, toId(contentId), reason);
  ok(res, { _id: id }, 'Report submitted', 201);
}));

/* ------------------------------------------------------------------- admin */
api.get('/admin/summary', auth, admin, wrap(async (req, res) => {
  const n = async sql => Number((await db.one(sql)).c);
  ok(res, {
    users: await n('SELECT COUNT(*) AS c FROM users'),
    notesPending: await n("SELECT COUNT(*) AS c FROM notes WHERE moderation_status = 'pending'"),
    reportsPending: await n("SELECT COUNT(*) AS c FROM reports WHERE status = 'pending'"),
    contributionsPending: await n("SELECT COUNT(*) AS c FROM contributions WHERE verification_status = 'pending'"),
    sessions: await n('SELECT COUNT(*) AS c FROM learning_sessions')
  });
}));

api.get('/admin/users', auth, admin, wrap(async (req, res) => {
  ok(res, (await db.query('SELECT * FROM users ORDER BY created_at DESC, id DESC LIMIT 200')).map(adminUser));
}));

api.patch('/admin/users/:id/status', auth, admin, wrap(async (req, res) => {
  const id = toId(req.params.id);
  if (!['active', 'suspended'].includes(req.body.status)) throw httpErr(400, 'Invalid status.');
  if (id === req.user.id) throw httpErr(400, 'You cannot change your own account status.');
  const r = await db.run('UPDATE users SET status = ? WHERE id = ?', [req.body.status, id]);
  if (!r.affectedRows) throw httpErr(404, 'User not found.');
  ok(res, adminUser(await db.one('SELECT * FROM users WHERE id = ?', [id])));
}));

api.get('/admin/notes', auth, admin, wrap(async (req, res) => {
  const st = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
  const rows = await db.query(`${NOTE_SELECT} WHERE n.moderation_status = ? ORDER BY n.created_at DESC, n.id DESC`, [st]);
  ok(res, rows.map(r => noteJson(r, true, true)));
}));

api.patch('/admin/notes/:id/moderate', auth, admin, wrap(async (req, res) => {
  const id = toId(req.params.id), status = req.body.status;
  if (!['approved', 'rejected'].includes(status)) throw httpErr(400, 'Choose approved or rejected.');
  const n = await db.one('SELECT * FROM notes WHERE id = ?', [id]);
  if (!n) throw httpErr(404, 'Note not found.');
  await db.run('UPDATE notes SET moderation_status = ? WHERE id = ?', [status, id]);
  await notify(n.uploader_id, 'note', `Note ${status}`, `Your note “${n.title}” was ${status}.`);
  if (status === 'approved') {
    await db.transaction(async tx => {
      const c = await tx.one("SELECT * FROM contributions WHERE user_id = ? AND type = 'note' AND reference_id = ? FOR UPDATE", [n.uploader_id, n.id]);
      if (c && c.verification_status === 'approved') return; // points were already given
      if (c) {
        await tx.query("UPDATE contributions SET verification_status = 'approved', verified_by = ?, verified_at = ?, points = 10 WHERE id = ?",
          [req.user.id, new Date(), c.id]);
      } else {
        await tx.insert(
          "INSERT INTO contributions (user_id, type, reference_id, verification_status, verified_by, verified_at, points) VALUES (?,?,?,?,?,?,?)",
          [n.uploader_id, 'note', n.id, 'approved', req.user.id, new Date(), 10]);
      }
      await tx.query('UPDATE users SET points = points + 10 WHERE id = ?', [n.uploader_id]);
    });
  }
  ok(res, noteJson(await db.one(`${NOTE_SELECT} WHERE n.id = ?`, [id])));
}));

const CONTRIB_SELECT = `SELECT c.*, u.name AS user_name, u.email AS user_email
  FROM contributions c JOIN users u ON u.id = c.user_id`;

api.get('/admin/contributions', auth, admin, wrap(async (req, res) => {
  const st = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
  const rows = await db.query(`${CONTRIB_SELECT} WHERE c.verification_status = ? ORDER BY c.created_at DESC, c.id DESC`, [st]);
  ok(res, rows.map(c => contributionJson(c, true)));
}));

api.patch('/admin/contributions/:id', auth, admin, wrap(async (req, res) => {
  const id = toId(req.params.id), status = req.body.status;
  if (!['approved', 'rejected'].includes(status)) throw httpErr(400, 'Invalid status.');
  await db.transaction(async tx => {
    const c = await tx.one('SELECT * FROM contributions WHERE id = ? FOR UPDATE', [id]);
    if (!c) throw httpErr(404, 'Contribution not found.');
    if (c.verification_status !== 'pending') throw httpErr(400, 'This contribution was already reviewed.');
    let points = 0;
    if (status === 'approved') {
      points = Math.max(0, Math.min(100, +req.body.points || 10));
      await tx.query('UPDATE users SET points = points + ? WHERE id = ?', [points, c.user_id]);
    }
    await tx.query('UPDATE contributions SET verification_status = ?, verified_by = ?, verified_at = ?, points = ? WHERE id = ?',
      [status, req.user.id, new Date(), points, id]);
  });
  ok(res, contributionJson(await db.one(`${CONTRIB_SELECT} WHERE c.id = ?`, [id])));
}));

api.get('/admin/reports', auth, admin, wrap(async (req, res) => {
  const st = clip(req.query.status || 'pending', 20);
  const rows = await db.query(
    `SELECT r.*, u.name AS reporter_name, u.email AS reporter_email FROM reports r JOIN users u ON u.id = r.reporter_id
     WHERE r.status = ? ORDER BY r.created_at DESC, r.id DESC`, [st]);
  ok(res, rows.map(r => ({
    _id: r.id, contentType: r.content_type, contentId: r.content_id, reason: r.reason, status: r.status, createdAt: r.created_at,
    reporterId: { _id: r.reporter_id, name: r.reporter_name, email: r.reporter_email }
  })));
}));

api.patch('/admin/reports/:id', auth, admin, wrap(async (req, res) => {
  const id = toId(req.params.id);
  const r = await db.run('UPDATE reports SET status = ? WHERE id = ?', [clip(req.body.status || 'resolved', 20), id]);
  if (!r.affectedRows) throw httpErr(404, 'Report not found.');
  const row = await db.one('SELECT * FROM reports WHERE id = ?', [id]);
  ok(res, { _id: row.id, contentType: row.content_type, contentId: row.content_id, reason: row.reason, status: row.status });
}));

// Unknown API routes -> JSON 404 (instead of returning the web page)
api.use((req, res) => res.status(404).json({ success: false, message: 'API route not found.' }));

/* --------------------------------------------------- Socket.IO (private chat) */
io.use(async (socket, next) => {
  try {
    const p = jwt.verify(socket.handshake.auth?.token, process.env.JWT_SECRET);
    const u = await db.one('SELECT * FROM users WHERE id = ?', [p.id]);
    if (!u || u.status !== 'active') return next(new Error('Unauthorized'));
    socket.user = u;
    next();
  } catch (e) { next(new Error('Unauthorized')); }
});
io.on('connection', socket => {
  socket.join(String(socket.user.id));
  socket.on('conversation:join', async id => {
    try { if (Number.isInteger(+id) && (await isParticipant(+id, socket.user.id))) socket.join(String(+id)); } catch (e) { /* ignore */ }
  });
  socket.on('message:send', async ({ conversationId, body } = {}) => {
    try {
      const cid = +conversationId;
      if (!Number.isInteger(cid) || !(await isParticipant(cid, socket.user.id))) return;
      await saveMessage(cid, socket.user, body);
    } catch (e) { socket.emit('chat:error', 'Unable to send message.'); }
  });
});

// Any other page -> the web app
app.get('*', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

/* ------------------------------------------------------------------- start */
async function start() {
  if (!process.env.JWT_SECRET) {
    console.error('❌ .env ফাইলে JWT_SECRET নেই। .env.example কপি করে .env বানান।');
    process.exit(1);
  }
  await initDb();
  console.log(`✅ MySQL connected — database "${process.env.DB_NAME || 'edushare'}" ready`);

  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const email = process.env.ADMIN_EMAIL.toLowerCase();
    if (!(await db.one('SELECT id FROM users WHERE email = ?', [email]))) {
      await db.insert("INSERT INTO users (name, email, password_hash, role) VALUES (?,?,?, 'admin')",
        [process.env.ADMIN_NAME || 'Admin', email, await bcrypt.hash(process.env.ADMIN_PASSWORD, 12)]);
      console.log(`👤 Admin account created: ${email}`);
    }
  }
  const port = process.env.PORT || 2000;
  server.on('error', e => {
    if (e.code === 'EADDRINUSE')
      console.error(`\n❌ পোর্ট ${port} আগে থেকেই ব্যবহার হচ্ছে। আগের টার্মিনালে চলা সার্ভার বন্ধ করুন (Ctrl+C), অথবা .env এ PORT=2001 দিন।\n`);
    else console.error(e);
    process.exit(1);
  });
  server.listen(port, () => console.log(`🚀 EduShare running at http://localhost:${port}`));
}
start().catch(e => {
  console.error('\n❌ সার্ভার চালু হয়নি:\n   ' + e.message + '\n');
  process.exit(1);
});
