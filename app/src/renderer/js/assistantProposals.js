import { button, warningHeading } from './assistantProposalsParts.js';

export function renderProposal({ proposal_id: id, proposal: p, synthetic, applied }) {
    const el = this.bubble('assistant', (synthetic ? 'Synthetic proposal · ' : '') + p.path + '\n' + p.reason);
    this.changeSets.attach(p, id, el, applied);
    // What the verifier could not account for is shown, not hidden: the person decides.
    const warnings = p.verification?.warnings || [];
    if (warnings.length) {
      const warn = document.createElement('div'); warn.className = 'proposal-warning'; warn.setAttribute('role', 'note');
      // An applied write is not asking anything: the verifier's doubt is part of the record of it.
      const heading = warningHeading(applied);
      warn.textContent = heading + '\n' + warnings.map(w => '• ' + w).join('\n');
      el.append(warn);
    }
    const details = document.createElement('details'); details.open = true;
    const summary = document.createElement('summary'); summary.textContent = 'Review changes'; details.append(summary);
    const hunks = p.verification?.hunks;
    if (p.move_to) {
      summary.textContent = `Move ${p.path} to ${p.move_to}`;
    } else if (p.remove) {
      // A removal has no after-text to show: what matters is the note that goes, in full.
      summary.textContent = 'Review the note being removed';
      const pre = document.createElement('pre'); pre.className = 'assistant-diff assistant-new-note';
      pre.textContent = p.old_text; details.append(pre);
    } else if (p.exists === false || !p.old_text) {
      // A new note: the note itself, as it will be written, not a diff against nothing.
      summary.textContent = 'Review the new note';
      const pre = document.createElement('pre'); pre.className = 'assistant-diff assistant-new-note'; pre.textContent = p.new_text;
      details.append(pre);
    } else if (hunks?.length) {
      for (const h of hunks) {
        const pre = document.createElement('pre'); pre.className = 'assistant-diff';
        pre.textContent = `Line ${h.old_start_line}\n${h.context_before || ''}\n` +
          h.old.split('\n').map(x => '- ' + x).join('\n') + '\n' + h.new.split('\n').map(x => '+ ' + x).join('\n');
        details.append(pre);
      }
    } else { const pre = document.createElement('pre'); pre.textContent = 'Before:\n' + p.old_text + '\nAfter:\n' + p.new_text; details.append(pre); }
    const status = document.createElement('div'); status.setAttribute('role', 'status');
    if (applied) {
      // Full access writes the note as it is made, so there is nothing to decide here: the card is the
      // record of what was written, and the undo the engine's own acceptance path offers.
      status.textContent = p.move_to ? `Moved to ${p.move_to} — full access is on.` : p.remove
        ? 'Removed from the vault — full access is on, so this did not wait for you.'
        : 'Applied to the note — full access is on, so this did not wait for you.';
      el.append(details, status, button('Undo this change', () => this.api.undo(p.move_to || p.path)));
      return;
    }
    const settle = text => { this.changeSets.decide(p, id, /^Accepted/.test(text) ? 'accepted' : text === 'Discarded' ? 'rejected' : 'expired'); this.pending.delete(expire); this.cards.delete(id); this.held.delete(release); accept.remove(); discard.remove(); status.textContent = text; };
    const expire = () => settle('Review closed — resume the unfinished task above the prompt if it is offered, or ask again.');
    const accept = button('Accept change', async () => {
      let result;
      try { result = await this.api.proposal(id, true); } catch (e) { status.textContent = e.message; return; }
      if (!result.ok) {
        if (p.change_set) { settle('Conflict — refresh this note before trying again.'); this.changeSets.decide(p, id, 'refused'); }
        status.textContent = result.message || 'Conflict — request a fresh proposal'; return;
      }
      settle('Accepted'); el.append(button('Undo accepted change', () => this.api.undo(p.move_to || p.path)));
    });
    const discard = button('Discard', async () => {
      try { await this.api.proposal(id, false); settle('Discarded'); } catch (error) { status.textContent = error.message; }
    });
    // The engine decides a proposal only after its turn: a later edit in the same turn may replace it.
    const release = outcome => {
      if (outcome === 'cancelled') return settle('Stopped before the assistant finished — nothing was applied.');
      this.held.delete(release); accept.disabled = discard.disabled = false; status.textContent = '';
    };
    if (this.busy) {
      accept.disabled = discard.disabled = true; status.textContent = 'You can accept or discard this when the assistant finishes.';
      this.held.add(release);
    }
    el.append(details, accept, discard, status);
    this.pending.add(expire);
    this.cards.set(id, settle);
}
