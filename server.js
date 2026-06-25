// server.js
require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const db = require('./db');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

// Make sure tables exist. On serverless (Vercel) this runs once per cold
// start; every route awaits this promise before touching the DB.
const dbReady = db.init();

// --- Email transporter (Gmail SMTP via Nodemailer) ---
// If EMAIL_USER / EMAIL_PASS are not set, we just log the email instead of
// sending it, so the rest of the system (DB + tracking + dashboard) still
// works for local testing / demo purposes.
const emailConfigured = !!(process.env.EMAIL_USER && process.env.EMAIL_PASS);
const transporter = emailConfigured
  ? nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    })
  : null;

// --- BONUS: simple rule-based lead classification (no external AI API needed) ---
function classifyLead(requirement = '') {
  const text = requirement.toLowerCase();
  const rules = [
    { keywords: ['chatbot', 'ai', 'automation', 'machine learning', 'nlp', 'ml model'], category: 'AI Automation' },
    { keywords: ['website', 'web app', 'web development', 'landing page', 'frontend', 'backend'], category: 'Web Development' },
    { keywords: ['app', 'android', 'ios', 'mobile'], category: 'Mobile App Development' },
    { keywords: ['marketing', 'seo', 'ads', 'social media', 'campaign'], category: 'Digital Marketing' },
    { keywords: ['consult', 'strategy', 'advice'], category: 'Consulting' },
  ];
  let category = 'Other';
  for (const rule of rules) {
    if (rule.keywords.some((k) => text.includes(k))) {
      category = rule.category;
      break;
    }
  }
  const urgentWords = ['urgent', 'asap', 'immediately', 'today', 'critical'];
  const priority = urgentWords.some((w) => text.includes(w)) ? 'High' : 'Medium';
  return { category, priority };
}

// 1x1 transparent PNG used as the open-tracking pixel
const TRACKING_PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);

function escapeHtml(str = '') {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// --- 1. Lead capture + auto email ---
app.post('/api/leads', async (req, res) => {
  try {
    await dbReady;
    const { name, email, phone, company, requirement } = req.body;
    if (!name || !email || !phone || !requirement) {
      return res.status(400).json({ error: 'name, email, phone and requirement are required.' });
    }

    const { category, priority } = classifyLead(requirement);

    const leadId = await db.insertLead({ name, email, phone, company, requirement, category, priority });

    const trackingId = crypto.randomUUID();
    const targetUrl = process.env.LEARN_MORE_URL || 'https://example.com';

    await db.insertTracking({ leadId, trackingId, clickTargetUrl: targetUrl });

    const openPixelUrl = `${BASE_URL}/track/open/${trackingId}.png`;
    const clickUrl = `${BASE_URL}/track/click/${trackingId}`;

    const html = `
      <div style="font-family: Arial, sans-serif; max-width:600px; margin:auto; line-height:1.6;">
        <p>Hi ${escapeHtml(name)},</p>
        <p>Thank you for reaching out.</p>
        <p>We received your requirement: "<strong>${escapeHtml(requirement)}</strong>"</p>
        <p>
          <a href="${clickUrl}" style="background:#4F46E5;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block;">
            Learn more
          </a>
        </p>
        <p>Regards,<br/>Team</p>
        <img src="${openPixelUrl}" width="1" height="1" style="display:none;" alt="" />
      </div>
    `;

    if (emailConfigured) {
      await transporter.sendMail({
        from: `"Team" <${process.env.EMAIL_USER}>`,
        to: email,
        subject: 'Thanks for reaching out!',
        html,
      });
    } else {
      console.log('--- EMAIL NOT CONFIGURED (set EMAIL_USER/EMAIL_PASS in .env) ---');
      console.log(`Would send to: ${email}`);
      console.log(html);
    }

    res.status(201).json({ success: true, leadId, category, priority, emailSent: emailConfigured });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// --- 2. Open tracking pixel ---
app.get('/track/open/:trackingId.png', async (req, res) => {
  try {
    await dbReady;
    await db.markOpened(req.params.trackingId);
  } catch (err) {
    console.error(err);
  }
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.send(TRACKING_PIXEL);
});

// --- 3. Click tracking + redirect ---
app.get('/track/click/:trackingId', async (req, res) => {
  try {
    await dbReady;
    const target = await db.getClickTarget(req.params.trackingId);
    await db.markClicked(req.params.trackingId);
    return res.redirect(target || 'https://example.com');
  } catch (err) {
    console.error(err);
    return res.redirect('https://example.com');
  }
});

// --- 4. Analytics dashboard data ---
app.get('/api/stats', async (req, res) => {
  try {
    await dbReady;
    const stats = await db.getStats();
    res.json({
      ...stats,
      openRate: stats.totalSent ? Math.round((stats.totalOpened / stats.totalSent) * 100) : 0,
      clickRate: stats.totalSent ? Math.round((stats.totalClicked / stats.totalSent) * 100) : 0,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

// Vercel runs this file as a serverless function (via api/index.js) and
// manages the HTTP server itself, so we must NOT call app.listen() there.
// Locally / on Render, this starts a normal long-running server.
if (!process.env.VERCEL) {
  app.listen(PORT, () => console.log(`Server running on ${BASE_URL}`));
}

module.exports = app;
