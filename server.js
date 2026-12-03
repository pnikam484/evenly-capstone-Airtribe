const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify({ groups: [], members: [], expenses: [], settlements: [] }, null, 2));
}

function loadDb() {
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}
function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}
function id(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}
function inviteCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}
function nowIso() {
  return new Date().toISOString();
}
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1_000_000) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}
function cleanText(value, max = 120) {
  return String(value || '').trim().slice(0, max);
}
function publicMember(member) {
  return { id: member.id, name: member.name, upiId: member.upiId || '', joinedAt: member.joinedAt };
}
function findMemberByToken(db, token) {
  if (!token) return null;
  return db.members.find(m => m.token === token) || null;
}
function requireMember(db, req, groupId) {
  const token = req.headers['x-evenly-token'];
  const member = findMemberByToken(db, token);
  if (!member || member.groupId !== groupId) return null;
  return member;
}
function computeSplits(amountPaise, participantIds, splitType, splitInputs = []) {
  const ids = [...new Set(participantIds.filter(Boolean))];
  if (!ids.length) throw new Error('Choose at least one participant');
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw new Error('Amount must be greater than zero');
  const byId = new Map(splitInputs.map(s => [s.memberId, s]));
  let splits = [];
  if (splitType === 'equal') {
    const base = Math.floor(amountPaise / ids.length);
    let remainder = amountPaise - base * ids.length;
    splits = ids.map(memberId => ({ memberId, amountPaise: base + (remainder-- > 0 ? 1 : 0) }));
  } else if (splitType === 'custom') {
    splits = ids.map(memberId => ({ memberId, amountPaise: Math.round(Number(byId.get(memberId)?.amountPaise || 0)) }));
  } else if (splitType === 'percent') {
    splits = ids.map(memberId => ({ memberId, amountPaise: Math.round(amountPaise * Number(byId.get(memberId)?.percent || 0) / 100) }));
    const diff = amountPaise - splits.reduce((sum, s) => sum + s.amountPaise, 0);
    if (splits.length) splits[0].amountPaise += diff;
  } else if (splitType === 'shares') {
    const weights = ids.map(memberId => Math.max(0, Number(byId.get(memberId)?.shares || 1)));
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    if (!totalWeight) throw new Error('Shares must add up to more than zero');
    splits = ids.map((memberId, i) => ({ memberId, amountPaise: Math.floor(amountPaise * weights[i] / totalWeight) }));
    let remainder = amountPaise - splits.reduce((sum, s) => sum + s.amountPaise, 0);
    for (let i = 0; remainder > 0; i = (i + 1) % splits.length) { splits[i].amountPaise += 1; remainder -= 1; }
  } else {
    throw new Error('Unsupported split type');
  }
  const total = splits.reduce((sum, s) => sum + s.amountPaise, 0);
  if (total !== amountPaise) throw new Error('Split amounts must add up to the expense total');
  if (splits.some(s => s.amountPaise < 0)) throw new Error('Split amounts cannot be negative');
  return splits;
}
function pairwiseBalances(db, groupId, memberId) {
  const net = new Map();
  const add = (otherId, delta) => net.set(otherId, (net.get(otherId) || 0) + delta);
  for (const expense of db.expenses.filter(e => e.groupId === groupId)) {
    for (const split of expense.splits) {
      if (split.memberId === expense.payerId) continue;
      if (expense.payerId === memberId) add(split.memberId, split.amountPaise); // positive: other owes me
      if (split.memberId === memberId) add(expense.payerId, -split.amountPaise); // negative: I owe payer
    }
  }
  for (const settlement of db.settlements.filter(s => s.groupId === groupId && s.status === 'confirmed')) {
    if (settlement.fromMemberId === memberId) add(settlement.toMemberId, settlement.amountPaise);
    if (settlement.toMemberId === memberId) add(settlement.fromMemberId, -settlement.amountPaise);
  }
  return [...net.entries()].filter(([, amount]) => amount !== 0).map(([otherMemberId, amountPaise]) => ({ otherMemberId, amountPaise }));
}
function scoreboard(db, groupId) {
  const members = db.members.filter(m => m.groupId === groupId);
  const expenses = db.expenses.filter(e => e.groupId === groupId);
  const settlements = db.settlements.filter(s => s.groupId === groupId);
  const activeMemberIds = new Set();
  let owedValuePaise = 0;
  for (const expense of expenses) {
    activeMemberIds.add(expense.payerId);
    for (const split of expense.splits) {
      activeMemberIds.add(split.memberId);
      if (split.memberId !== expense.payerId) owedValuePaise += split.amountPaise;
    }
  }
  const expenseDays = new Set(expenses.map(e => String(e.date || e.createdAt).slice(0, 10)));
  const settledWithin7Paise = settlements
    .filter(s => s.status === 'confirmed' && s.confirmedAt && (new Date(s.confirmedAt) - new Date(s.createdAt)) <= 7 * 24 * 60 * 60 * 1000)
    .reduce((sum, s) => sum + s.amountPaise, 0);
  return {
    usersOnboarded: members.filter(m => activeMemberIds.has(m.id)).length,
    repeatTransactions: expenseDays.size >= 2,
    repeatDays: expenseDays.size,
    settlementRate: owedValuePaise ? Math.round((settledWithin7Paise / owedValuePaise) * 1000) / 10 : 0,
    owedValuePaise,
    settledWithin7Paise,
    definitions: {
      usersOnboarded: 'Members who joined this group and appear as payer or participant in at least one logged expense.',
      repeatTransactions: 'True when the group logs expenses on at least two different calendar days.',
      settlementRate: 'Confirmed settlement value within 7 days of the settlement request, divided by non-payer owed value from logged expenses.'
    }
  };
}
function stateForMember(db, group, member) {
  const members = db.members.filter(m => m.groupId === group.id).map(publicMember);
  const memberName = memberId => members.find(m => m.id === memberId)?.name || 'Friend';
  const myExpenses = db.expenses
    .filter(e => e.groupId === group.id && (e.payerId === member.id || e.splits.some(s => s.memberId === member.id)))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map(e => ({ ...e, payerName: memberName(e.payerId), splits: e.splits.map(s => ({ ...s, memberName: memberName(s.memberId) })) }));
  const mySettlements = db.settlements
    .filter(s => s.groupId === group.id && (s.fromMemberId === member.id || s.toMemberId === member.id))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map(s => ({ ...s, fromName: memberName(s.fromMemberId), toName: memberName(s.toMemberId) }));
  const balances = pairwiseBalances(db, group.id, member.id).map(b => ({ ...b, otherName: memberName(b.otherMemberId), otherUpiId: members.find(m => m.id === b.otherMemberId)?.upiId || '' }));
  return { group: { id: group.id, name: group.name, inviteCode: group.inviteCode, createdAt: group.createdAt }, me: publicMember(member), members, expenses: myExpenses, settlements: mySettlements, balances, scoreboard: scoreboard(db, group.id) };
}
function localParseExpense(text, members) {
  const amountMatch = String(text).match(/(?:₹|rs\.?|inr)?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i);
  const amountPaise = amountMatch ? Math.round(Number(amountMatch[1].replace(/,/g, '')) * 100) : 0;
  const lower = String(text).toLowerCase();
  const mentioned = members.filter(m => lower.includes(String(m.name || '').toLowerCase()));
  const title = cleanText(String(text).replace(/(?:₹|rs\.?|inr)?\s*\d+(?:,\d{3})*(?:\.\d{1,2})?/i, '').replace(/\s+/g, ' '), 80) || 'Shared expense';
  return { title, amountPaise, participantIds: mentioned.map(m => m.id), category: /cab|auto|uber|ola|train|metro/.test(lower) ? 'Travel' : /food|dinner|lunch|pizza|coffee|cafe|restaurant/.test(lower) ? 'Food' : 'Shared', aiUsed: false, note: 'Local fallback parser used. Set OPENAI_API_KEY on the server to enable the AI parser.' };
}
async function aiParseExpense(text, members) {
  if (!process.env.OPENAI_API_KEY) return localParseExpense(text, members);
  const prompt = `Extract a shared expense draft from this text. Return JSON only with title, amountPaise, participantNames, category. Known members: ${members.map(m => m.name).join(', ')}. Text: ${text}`;
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: process.env.OPENAI_MODEL || 'gpt-4o-mini', messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' } })
  });
  if (!response.ok) return localParseExpense(text, members);
  const data = await response.json();
  const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');
  const names = new Set((parsed.participantNames || []).map(n => String(n).toLowerCase()));
  return { title: cleanText(parsed.title || 'Shared expense', 80), amountPaise: Math.round(Number(parsed.amountPaise || 0)), participantIds: members.filter(m => names.has(String(m.name).toLowerCase())).map(m => m.id), category: cleanText(parsed.category || 'Shared', 30), aiUsed: true, note: 'AI parser used to turn messy bill text into an editable draft.' };
}

const mimeTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
function serveStatic(req, res) {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const filePath = path.join(PUBLIC_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    const index = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': mimeTypes['.html'] });
    return res.end(fs.readFileSync(index));
  }
  res.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream' });
  res.end(fs.readFileSync(filePath));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res);
    const db = loadDb();
    if (req.method === 'GET' && url.pathname === '/api/health') return sendJson(res, 200, { ok: true, service: 'evenly' });

    if (req.method === 'POST' && url.pathname === '/api/groups') {
      const body = await readBody(req);
      const groupName = cleanText(body.groupName, 80);
      const creatorName = cleanText(body.creatorName, 60);
      if (!groupName || !creatorName) return sendJson(res, 400, { error: 'Group name and your name are required' });
      const group = { id: id('grp'), name: groupName, inviteCode: inviteCode(), createdAt: nowIso() };
      const member = { id: id('mem'), groupId: group.id, name: creatorName, upiId: cleanText(body.upiId, 80), token: crypto.randomBytes(24).toString('hex'), joinedAt: nowIso() };
      db.groups.push(group); db.members.push(member); saveDb(db);
      return sendJson(res, 201, { group, member: publicMember(member), token: member.token });
    }

    if (req.method === 'POST' && url.pathname === '/api/groups/join') {
      const body = await readBody(req);
      const code = cleanText(body.inviteCode, 20).toUpperCase();
      const name = cleanText(body.name, 60);
      const group = db.groups.find(g => g.inviteCode === code);
      if (!group) return sendJson(res, 404, { error: 'Invite code not found' });
      if (!name) return sendJson(res, 400, { error: 'Your name is required' });
      const member = { id: id('mem'), groupId: group.id, name, upiId: cleanText(body.upiId, 80), token: crypto.randomBytes(24).toString('hex'), joinedAt: nowIso() };
      db.members.push(member); saveDb(db);
      return sendJson(res, 201, { group, member: publicMember(member), token: member.token });
    }

    if (req.method === 'GET' && url.pathname === '/api/state') {
      const groupId = url.searchParams.get('groupId');
      const group = db.groups.find(g => g.id === groupId);
      if (!group) return sendJson(res, 404, { error: 'Group not found' });
      const member = requireMember(db, req, groupId);
      if (!member) return sendJson(res, 401, { error: 'Join this group first' });
      return sendJson(res, 200, stateForMember(db, group, member));
    }

    if (req.method === 'POST' && url.pathname === '/api/expenses') {
      const body = await readBody(req);
      const group = db.groups.find(g => g.id === body.groupId);
      if (!group) return sendJson(res, 404, { error: 'Group not found' });
      const member = requireMember(db, req, group.id);
      if (!member) return sendJson(res, 401, { error: 'Join this group first' });
      const groupMemberIds = new Set(db.members.filter(m => m.groupId === group.id).map(m => m.id));
      const payerId = body.payerId || member.id;
      const participantIds = Array.isArray(body.participantIds) ? body.participantIds.filter(pid => groupMemberIds.has(pid)) : [];
      if (!groupMemberIds.has(payerId)) return sendJson(res, 400, { error: 'Payer must be in this group' });
      if (member.id !== payerId && !participantIds.includes(member.id)) return sendJson(res, 403, { error: 'Only the payer or a participant can log this expense' });
      const amountPaise = Math.round(Number(body.amountPaise || 0));
      const splits = computeSplits(amountPaise, participantIds, body.splitType || 'equal', Array.isArray(body.splits) ? body.splits : []);
      const expense = { id: id('exp'), groupId: group.id, title: cleanText(body.title || 'Shared expense', 100), category: cleanText(body.category || 'Shared', 40), amountPaise, payerId, participantIds, splitType: body.splitType || 'equal', splits, note: cleanText(body.note, 240), date: cleanText(body.date || nowIso().slice(0, 10), 10), createdBy: member.id, createdAt: nowIso() };
      db.expenses.push(expense); saveDb(db);
      return sendJson(res, 201, { expense });
    }

    if (req.method === 'POST' && url.pathname === '/api/settlements') {
      const body = await readBody(req);
      const group = db.groups.find(g => g.id === body.groupId);
      if (!group) return sendJson(res, 404, { error: 'Group not found' });
      const member = requireMember(db, req, group.id);
      if (!member) return sendJson(res, 401, { error: 'Join this group first' });
      if (body.fromMemberId !== member.id) return sendJson(res, 403, { error: 'Only the person who paid can mark this as paid' });
      const amountPaise = Math.round(Number(body.amountPaise || 0));
      if (!Number.isInteger(amountPaise) || amountPaise <= 0) return sendJson(res, 400, { error: 'Settlement amount must be greater than zero' });
      const settlement = { id: id('set'), groupId: group.id, fromMemberId: member.id, toMemberId: body.toMemberId, amountPaise, method: cleanText(body.method || 'UPI', 30), status: 'pending', createdAt: nowIso(), confirmedAt: null };
      db.settlements.push(settlement); saveDb(db);
      return sendJson(res, 201, { settlement });
    }

    const confirmMatch = url.pathname.match(/^\/api\/settlements\/([^/]+)\/confirm$/);
    if (req.method === 'POST' && confirmMatch) {
      const body = await readBody(req);
      const settlement = db.settlements.find(s => s.id === confirmMatch[1]);
      if (!settlement) return sendJson(res, 404, { error: 'Settlement not found' });
      const member = requireMember(db, req, settlement.groupId);
      if (!member || member.id !== settlement.toMemberId) return sendJson(res, 403, { error: 'Only the payer being repaid can confirm this' });
      if (settlement.status !== 'pending') return sendJson(res, 409, { error: 'This settlement is already closed' });
      settlement.status = body.decision === 'reject' ? 'rejected' : 'confirmed';
      settlement.confirmedAt = settlement.status === 'confirmed' ? nowIso() : null;
      saveDb(db);
      return sendJson(res, 200, { settlement });
    }

    if (req.method === 'POST' && url.pathname === '/api/ai/parse-expense') {
      const body = await readBody(req);
      const group = db.groups.find(g => g.id === body.groupId);
      if (!group) return sendJson(res, 404, { error: 'Group not found' });
      const member = requireMember(db, req, group.id);
      if (!member) return sendJson(res, 401, { error: 'Join this group first' });
      const members = db.members.filter(m => m.groupId === group.id).map(publicMember);
      const draft = await aiParseExpense(cleanText(body.text, 1000), members);
      return sendJson(res, 200, { draft });
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    return sendJson(res, 400, { error: error.message || 'Something went wrong' });
  }
});

server.listen(PORT, () => {
  console.log(`Evenly running at http://localhost:${PORT}`);
});
