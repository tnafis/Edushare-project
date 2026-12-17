const jwt = require('jsonwebtoken');
const { db } = require('../db');

// Loads the signed-in user (must be active) into req.user
exports.auth = async (req, res, next) => {
  try {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!token) return res.status(401).json({ success: false, message: 'Please sign in.' });
    const p = jwt.verify(token, process.env.JWT_SECRET);
    const u = await db.one('SELECT * FROM users WHERE id = ?', [p.id]);
    if (!u || u.status !== 'active')
      return res.status(401).json({ success: false, message: 'Account unavailable.' });
    req.user = u;
    next();
  } catch (e) {
    res.status(401).json({ success: false, message: 'Invalid or expired session.' });
  }
};

exports.admin = (req, res, next) => {
  if (req.user?.role !== 'admin')
    return res.status(403).json({ success: false, message: 'Administrator access required.' });
  next();
};
