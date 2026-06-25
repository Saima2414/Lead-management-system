// db.js
//
// Vercel runs your app as serverless functions — the local filesystem is
// wiped between invocations, so a plain SQLite file does NOT reliably
// persist there. To keep the same codebase working everywhere, this file
// auto-detects the environment:
//
//   - If POSTGRES_URL / DATABASE_URL is set (e.g. after you add "Storage ->
//     Postgres" in the Vercel dashboard) -> uses Postgres. Persistent, works
//     on Vercel.
//   - Otherwise -> uses Node's built-in SQLite (node:sqlite). Zero setup,
//     great for local dev or for always-on hosts like Render.
//
// Every exported function is async so server.js doesn't need to care which
// backend is active.

const connectionString = process.env.POSTGRES_URL || process.env.DATABASE_URL;
const usingPostgres = !!connectionString;

let pgPool;
let sqliteDb;

if (usingPostgres) {
  const { Pool } = require('pg');
  pgPool = new Pool({ connectionString, ssl: { rejectUnauthorized: false } });
} else {
  const { DatabaseSync } = require('node:sqlite');
  sqliteDb = new DatabaseSync('leads.db');
}

let readyPromise = null;

function init() {
  if (readyPromise) return readyPromise;
  readyPromise = (async () => {
    if (usingPostgres) {
      await pgPool.query(`
        CREATE TABLE IF NOT EXISTS leads (
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          phone TEXT NOT NULL,
          company TEXT,
          requirement TEXT NOT NULL,
          category TEXT,
          priority TEXT,
          created_at TIMESTAMP DEFAULT NOW()
        );
      `);
      await pgPool.query(`
        CREATE TABLE IF NOT EXISTS email_tracking (
          id SERIAL PRIMARY KEY,
          lead_id INTEGER NOT NULL REFERENCES leads(id),
          tracking_id TEXT UNIQUE NOT NULL,
          sent_at TIMESTAMP DEFAULT NOW(),
          opened BOOLEAN DEFAULT FALSE,
          opened_at TIMESTAMP,
          clicked BOOLEAN DEFAULT FALSE,
          clicked_at TIMESTAMP,
          click_target_url TEXT
        );
      `);
    } else {
      sqliteDb.exec(`
        CREATE TABLE IF NOT EXISTS leads (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          email TEXT NOT NULL,
          phone TEXT NOT NULL,
          company TEXT,
          requirement TEXT NOT NULL,
          category TEXT,
          priority TEXT,
          created_at TEXT
        );
        CREATE TABLE IF NOT EXISTS email_tracking (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          lead_id INTEGER NOT NULL,
          tracking_id TEXT UNIQUE NOT NULL,
          sent_at TEXT,
          opened INTEGER DEFAULT 0,
          opened_at TEXT,
          clicked INTEGER DEFAULT 0,
          clicked_at TEXT,
          click_target_url TEXT,
          FOREIGN KEY (lead_id) REFERENCES leads(id)
        );
      `);
    }
  })();
  return readyPromise;
}

async function insertLead({ name, email, phone, company, requirement, category, priority }) {
  if (usingPostgres) {
    const r = await pgPool.query(
      `INSERT INTO leads (name, email, phone, company, requirement, category, priority)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [name, email, phone, company || '', requirement, category, priority]
    );
    return r.rows[0].id;
  }
  const stmt = sqliteDb.prepare(`
    INSERT INTO leads (name, email, phone, company, requirement, category, priority, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `);
  return stmt.run(name, email, phone, company || '', requirement, category, priority).lastInsertRowid;
}

async function insertTracking({ leadId, trackingId, clickTargetUrl }) {
  if (usingPostgres) {
    await pgPool.query(
      `INSERT INTO email_tracking (lead_id, tracking_id, click_target_url) VALUES ($1,$2,$3)`,
      [leadId, trackingId, clickTargetUrl]
    );
    return;
  }
  sqliteDb.prepare(`
    INSERT INTO email_tracking (lead_id, tracking_id, sent_at, click_target_url)
    VALUES (?, ?, datetime('now'), ?)
  `).run(leadId, trackingId, clickTargetUrl);
}

async function markOpened(trackingId) {
  if (usingPostgres) {
    await pgPool.query(
      `UPDATE email_tracking SET opened = TRUE, opened_at = COALESCE(opened_at, NOW()) WHERE tracking_id = $1`,
      [trackingId]
    );
    return;
  }
  sqliteDb.prepare(`
    UPDATE email_tracking SET opened = 1, opened_at = COALESCE(opened_at, datetime('now'))
    WHERE tracking_id = ?
  `).run(trackingId);
}

async function markClicked(trackingId) {
  if (usingPostgres) {
    await pgPool.query(
      `UPDATE email_tracking
       SET clicked = TRUE, clicked_at = COALESCE(clicked_at, NOW()),
           opened = TRUE, opened_at = COALESCE(opened_at, NOW())
       WHERE tracking_id = $1`,
      [trackingId]
    );
    return;
  }
  sqliteDb.prepare(`
    UPDATE email_tracking
    SET clicked = 1, clicked_at = COALESCE(clicked_at, datetime('now')),
        opened = 1, opened_at = COALESCE(opened_at, datetime('now'))
    WHERE tracking_id = ?
  `).run(trackingId);
}

async function getClickTarget(trackingId) {
  if (usingPostgres) {
    const r = await pgPool.query(`SELECT click_target_url FROM email_tracking WHERE tracking_id = $1`, [trackingId]);
    return r.rows[0]?.click_target_url;
  }
  return sqliteDb.prepare(`SELECT click_target_url FROM email_tracking WHERE tracking_id = ?`).get(trackingId)?.click_target_url;
}

async function getStats() {
  if (usingPostgres) {
    const totals = await pgPool.query(`
      SELECT
        (SELECT COUNT(*) FROM leads) AS total_leads,
        (SELECT COUNT(*) FROM email_tracking) AS total_sent,
        (SELECT COUNT(*) FROM email_tracking WHERE opened) AS total_opened,
        (SELECT COUNT(*) FROM email_tracking WHERE clicked) AS total_clicked
    `);
    const leadsRes = await pgPool.query(`
      SELECT l.id, l.name, l.email, l.phone, l.company, l.requirement, l.category, l.priority, l.created_at,
             e.opened, e.clicked
      FROM leads l
      LEFT JOIN email_tracking e ON e.lead_id = l.id
      ORDER BY l.id DESC LIMIT 100
    `);
    const t = totals.rows[0];
    return {
      totalLeads: Number(t.total_leads),
      totalSent: Number(t.total_sent),
      totalOpened: Number(t.total_opened),
      totalClicked: Number(t.total_clicked),
      leads: leadsRes.rows,
    };
  }

  const totalLeads = sqliteDb.prepare(`SELECT COUNT(*) as c FROM leads`).get().c;
  const totalSent = sqliteDb.prepare(`SELECT COUNT(*) as c FROM email_tracking`).get().c;
  const totalOpened = sqliteDb.prepare(`SELECT COUNT(*) as c FROM email_tracking WHERE opened = 1`).get().c;
  const totalClicked = sqliteDb.prepare(`SELECT COUNT(*) as c FROM email_tracking WHERE clicked = 1`).get().c;
  const leads = sqliteDb.prepare(`
    SELECT l.id, l.name, l.email, l.phone, l.company, l.requirement, l.category, l.priority, l.created_at,
           e.opened, e.clicked
    FROM leads l
    LEFT JOIN email_tracking e ON e.lead_id = l.id
    ORDER BY l.id DESC LIMIT 100
  `).all();

  return { totalLeads, totalSent, totalOpened, totalClicked, leads };
}

module.exports = {
  init, insertLead, insertTracking, markOpened, markClicked, getClickTarget, getStats, usingPostgres,
};
