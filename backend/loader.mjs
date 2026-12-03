import crypto from 'node:crypto';
const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Content-Type': 'application/json' };
let modP = null;
async function load() {
  const r = await fetch(process.env.CODE_URL);
  if (!r.ok) throw new Error('fetch ' + r.status);
  const code = await r.text();
  if (crypto.createHash('sha256').update(code).digest('hex') !== process.env.CODE_SHA256) throw new Error('hash mismatch');
  return (await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))).default;
}
export default {
  async fetch(req) {
    try { modP ||= load(); const m = await modP; return await m.fetch(req); }
    catch (e) { modP = null; console.error(e); return new Response(JSON.stringify({ error: 'Server is waking up, try again in a moment' }), { status: 503, headers: H }); }
  },
};
