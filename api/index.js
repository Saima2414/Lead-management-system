// Vercel routes every request here (see vercel.json). We simply hand off
// to the same Express app used for local dev / Render — nothing else
// needs to change between environments.
module.exports = require('../server');
