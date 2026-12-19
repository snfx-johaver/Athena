(function () {
  'use strict';
  const panel = document.querySelector('[data-keeper-review]');
  if (!panel) return;
  const status = panel.querySelector('[data-review-status]');
  const list = panel.querySelector('[data-review-list]');
  const loadButton = panel.querySelector('[data-review-load]');

  async function request(url, body) {
    const options = { cache: 'no-store', credentials: 'same-origin' };
    if (body) {
      const token = await window.snfxAuthSession.csrf();
      if (!token) throw new Error('Could not obtain a CSRF token.');
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Memory review failed (${response.status}).`);
    return data;
  }

  async function load() {
    loadButton.disabled = true;
    list.replaceChildren();
    try {
      const data = await request('/api/frost/keeper/turn-proposals');
      if (!Array.isArray(data.candidates)) throw new Error('Invalid memory review response.');
      for (const candidate of data.candidates) {
        const article = document.createElement('article');
        const info = document.createElement('p');
        info.textContent = `${candidate.source_agent} · ${candidate.source_turn} · ${candidate.created_at} · confidence ${candidate.confidence}`;
        const label = document.createElement('label');
        label.textContent = 'Proposed fact';
        const claim = document.createElement('textarea');
        claim.className = 'input';
        claim.maxLength = 500;
        claim.value = candidate.claim;
        label.appendChild(claim);
        const approve = document.createElement('button');
        approve.type = 'button'; approve.className = 'btn btn-primary'; approve.textContent = 'Approve';
        const reject = document.createElement('button');
        reject.type = 'button'; reject.className = 'btn btn-secondary'; reject.textContent = 'Reject';
        let approved = false;
        async function decide(decision) {
          approve.disabled = true; reject.disabled = true;
          try {
            const body = { decision };
            if (decision === 'approved' && claim.value !== candidate.claim) body.claim = claim.value;
            const result = await request(`/api/frost/keeper/turn-proposals/${encodeURIComponent(candidate.id)}/decision`, body);
            if (result.indexing === 'unavailable') {
              approved = true;
              claim.disabled = true;
              reject.disabled = true;
              approve.textContent = 'Retry indexing';
              approve.disabled = false;
              status.textContent = 'Approved, but recall indexing is unavailable. Retry indexing before relying on recall.';
            } else {
              article.remove();
              status.textContent = decision === 'approved' ? 'Approved and indexed.' : 'Rejected.';
            }
          } catch (error) {
            status.textContent = error.message;
            approve.disabled = false; reject.disabled = approved;
          }
        }
        approve.addEventListener('click', () => void decide('approved'));
        reject.addEventListener('click', () => void decide('rejected'));
        article.append(info, label, approve, reject);
        list.appendChild(article);
      }
      status.textContent = data.candidates.length ? `${data.candidates.length} pending proposals.` : 'No pending proposals.';
    } catch (error) {
      status.textContent = error.message;
    } finally { loadButton.disabled = false; }
  }
  loadButton.addEventListener('click', () => void load());
})();
