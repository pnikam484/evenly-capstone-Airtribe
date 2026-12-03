const $ = selector => document.querySelector(selector);
const money = paise => `₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
let session = JSON.parse(localStorage.getItem('evenlySession') || 'null');
let state = null;

function toast(message) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 3200);
}
async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (session?.token) headers['x-evenly-token'] = session.token;
  const response = await fetch(path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
function saveSession(next) {
  session = next;
  localStorage.setItem('evenlySession', JSON.stringify(session));
}
function clearSession() {
  session = null;
  state = null;
  localStorage.removeItem('evenlySession');
  render();
}
async function loadState() {
  if (!session) return render();
  state = await api(`/api/state?groupId=${encodeURIComponent(session.group.id)}`);
  render();
}
function render() {
  $('#startView').classList.toggle('hidden', Boolean(session));
  $('#appView').classList.toggle('hidden', !session);
  if (!session || !state) return;
  $('#groupName').textContent = state.group.name;
  $('#inviteCode').textContent = state.group.inviteCode;
  $('#scoreUsers').textContent = state.scoreboard.usersOnboarded;
  $('#scoreRate').textContent = `${state.scoreboard.settlementRate}%`;
  $('#scoreRepeat').textContent = state.scoreboard.repeatTransactions ? 'Yes' : 'Not yet';
  $('#scoreNote').textContent = state.scoreboard.definitions.settlementRate;

  $('#payerSelect').innerHTML = state.members.map(m => `<option value="${m.id}" ${m.id === state.me.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('');
  renderParticipants();
  renderBalances();
  renderPending();
  renderExpenses();
}
function renderParticipants() {
  const splitType = $('#splitType').value;
  const unit = splitType === 'custom' ? '₹' : splitType === 'percent' ? '%' : splitType === 'shares' ? 'shares' : '';
  $('#participantList').innerHTML = state.members.map(m => `
    <label class="participant">
      <input type="checkbox" name="participant" value="${m.id}" checked />
      <span>${escapeHtml(m.name)}${m.id === state.me.id ? ' <span class="badge">you</span>' : ''}</span>
      ${splitType === 'equal' ? '<span class="muted small">equal</span>' : `<input type="number" min="0" step="0.01" data-split-for="${m.id}" placeholder="${unit}" />`}
    </label>`).join('');
}
function renderBalances() {
  const wrap = $('#balances');
  if (!state.balances.length) {
    wrap.innerHTML = '<p class="muted">All settled between you and everyone else.</p>';
    return;
  }
  wrap.innerHTML = state.balances.map(balance => {
    const owesMe = balance.amountPaise > 0;
    const upi = balance.otherUpiId ? `upi://pay?pa=${encodeURIComponent(balance.otherUpiId)}&pn=${encodeURIComponent(balance.otherName)}&am=${(Math.abs(balance.amountPaise) / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent('Evenly settlement')}` : '';
    return `<div class="row">
      <div><strong>${escapeHtml(balance.otherName)}</strong><span class="muted">${owesMe ? 'owes you' : 'you owe'}</span>${!owesMe && upi ? `<br><a class="paylink" href="${upi}">Open UPI pay link</a>` : ''}</div>
      <div style="text-align:right"><div class="amount ${owesMe ? 'positive' : 'negative'}">${money(balance.amountPaise)}</div>${!owesMe ? `<button data-settle="${balance.otherMemberId}" data-amount="${Math.abs(balance.amountPaise)}">I paid</button>` : ''}</div>
    </div>`;
  }).join('');
  wrap.querySelectorAll('[data-settle]').forEach(button => button.addEventListener('click', async () => {
    await api('/api/settlements', { method: 'POST', body: JSON.stringify({ groupId: state.group.id, fromMemberId: state.me.id, toMemberId: button.dataset.settle, amountPaise: Number(button.dataset.amount), method: 'UPI' }) });
    toast('Marked as paid. The payer confirms before it counts as settled.');
    await loadState();
  }));
}
function renderPending() {
  const pending = state.settlements.filter(s => s.status === 'pending');
  const wrap = $('#pendingSettlements');
  if (!pending.length) { wrap.innerHTML = '<p class="muted">Nothing waiting.</p>'; return; }
  wrap.innerHTML = pending.map(s => `<div class="row">
    <div><strong>${escapeHtml(s.fromName)} → ${escapeHtml(s.toName)}</strong><span class="muted">${s.toMemberId === state.me.id ? 'Confirm only if the money reached you.' : 'Waiting for payer confirmation.'}</span></div>
    <div style="text-align:right"><div class="amount">${money(s.amountPaise)}</div>${s.toMemberId === state.me.id ? `<button data-confirm="${s.id}">Confirm</button> <button data-reject="${s.id}">Reject</button>` : ''}</div>
  </div>`).join('');
  wrap.querySelectorAll('[data-confirm]').forEach(button => button.addEventListener('click', () => decide(button.dataset.confirm, 'confirm')));
  wrap.querySelectorAll('[data-reject]').forEach(button => button.addEventListener('click', () => decide(button.dataset.reject, 'reject')));
}
async function decide(id, decision) {
  await api(`/api/settlements/${id}/confirm`, { method: 'POST', body: JSON.stringify({ decision }) });
  toast(decision === 'confirm' ? 'Settlement confirmed.' : 'Settlement rejected.');
  await loadState();
}
function renderExpenses() {
  const wrap = $('#expenses');
  if (!state.expenses.length) { wrap.innerHTML = '<p class="muted">Log the first shared expense above.</p>'; return; }
  wrap.innerHTML = state.expenses.map(expense => `<div class="row">
    <div><strong>${escapeHtml(expense.title)}</strong><span class="muted">${escapeHtml(expense.category)} · paid by ${escapeHtml(expense.payerName)} · ${expense.date}</span><br><span class="small muted">${expense.splits.map(s => `${escapeHtml(s.memberName)} ${money(s.amountPaise)}`).join(' · ')}</span></div>
    <div class="amount">${money(expense.amountPaise)}</div>
  </div>`).join('');
}
function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]));
}

$('#createForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const data = await api('/api/groups', { method: 'POST', body: JSON.stringify(Object.fromEntries(form.entries())) });
  saveSession(data);
  toast('Group created. Share the invite code with your friends.');
  await loadState();
});
$('#joinForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const data = await api('/api/groups/join', { method: 'POST', body: JSON.stringify(Object.fromEntries(form.entries())) });
  saveSession(data);
  toast('Joined. Your balances stay private to the people involved.');
  await loadState();
});
$('#leaveBtn').addEventListener('click', clearSession);
$('#copyInviteBtn')?.addEventListener('click', async () => {
  if (!state) return;
  const text = `Join my Evenly group "${state.group.name}" with invite code ${state.group.inviteCode}: ${location.origin}`;
  try {
    await navigator.clipboard.writeText(text);
    toast('Invite copied. Send it to your group.');
  } catch {
    toast(`Invite code: ${state.group.inviteCode}`);
  }
});
$('#splitType').addEventListener('change', renderParticipants);
$('#aiBtn').addEventListener('click', async () => {
  const text = $('#aiText').value.trim();
  if (!text) return toast('Paste a bill note first.');
  const { draft } = await api('/api/ai/parse-expense', { method: 'POST', body: JSON.stringify({ groupId: state.group.id, text }) });
  const form = $('#expenseForm');
  form.title.value = draft.title || '';
  form.amount.value = draft.amountPaise ? (draft.amountPaise / 100) : '';
  form.category.value = draft.category || 'Shared';
  if (draft.participantIds?.length) {
    document.querySelectorAll('input[name="participant"]').forEach(box => { box.checked = draft.participantIds.includes(box.value) || box.value === state.me.id; });
  }
  $('#aiNote').textContent = draft.note || 'Draft created. Review before logging.';
});
$('#expenseForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const participantIds = [...document.querySelectorAll('input[name="participant"]:checked')].map(box => box.value);
  const splitType = form.get('splitType');
  const splits = participantIds.map(memberId => {
    const input = document.querySelector(`[data-split-for="${memberId}"]`);
    const value = Number(input?.value || 0);
    if (splitType === 'custom') return { memberId, amountPaise: Math.round(value * 100) };
    if (splitType === 'percent') return { memberId, percent: value };
    if (splitType === 'shares') return { memberId, shares: value || 1 };
    return { memberId };
  });
  await api('/api/expenses', { method: 'POST', body: JSON.stringify({ groupId: state.group.id, title: form.get('title'), category: form.get('category'), amountPaise: Math.round(Number(form.get('amount')) * 100), payerId: form.get('payerId'), participantIds, splitType, splits, note: form.get('note') }) });
  event.currentTarget.reset();
  $('#splitType').value = 'equal';
  toast('Expense logged. Only the people involved see their balances.');
  await loadState();
});

loadState().catch(error => toast(error.message));
