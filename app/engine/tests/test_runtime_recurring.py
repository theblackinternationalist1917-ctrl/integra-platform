"""Increment 7's run identity: one logical run per slot, and what a repeat of it owes.

The slots below are built from a calendar tuple rather than from the module's own arithmetic, so a
wrong window floor cannot agree with itself and pass.
"""
import calendar
import json

import pytest

from integra_runtime.recurring import KEEP_CHECKPOINTS, RecurringError, RunLedger, slot

MORNING = calendar.timegm((2026, 10, 21, 8, 40, 0))      # 2026-10-21T08:40Z
LATER = calendar.timegm((2026, 10, 21, 8, 59, 59))       # still the 08:00 window
NEXT_HOUR = calendar.timegm((2026, 10, 21, 9, 1, 0))     # the 09:00 window


def ledger(tmp_path):
    return RunLedger(tmp_path / 'recurring')


def begin(led, at=MORNING, inputs=None, definition='weekly review', every='hour', full=False,
          **kwargs):
    return led.begin(definition, at, every,
                     {'Notes/a.md': 'mtime:1', 'Notes/b.md': 'mtime:2'} if inputs is None else inputs,
                     full=full, **kwargs)


def test_a_window_holds_every_moment_inside_it_and_the_next_window_is_another_run():
    assert slot(MORNING, 'hour') == '2026-10-21T08:00Z'
    assert slot(LATER, 'hour') == '2026-10-21T08:00Z'
    assert slot(NEXT_HOUR, 'hour') == '2026-10-21T09:00Z'
    assert slot(MORNING, 'day') == '2026-10-21T00:00Z'
    with pytest.raises(RecurringError):
        slot(MORNING, 'fortnight')


def test_the_same_slot_with_unchanged_inputs_owes_nothing(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    assert first['status'] == 'new' and first['attempts'] == 1
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'])
    again = begin(led, at=LATER)                       # a retry inside the same window
    assert again['run_id'] == first['run_id']
    assert again['status'] == 'unchanged'
    assert again['changed'] == []
    assert again['outputs'] == ['Summaries/week.md']
    runs = led.runs('weekly review')
    assert len(runs) == 1 and runs[0]['attempts'] == 1


def test_a_changed_input_is_a_refresh_that_names_only_what_moved(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'])
    moved = begin(led, inputs={'Notes/a.md': 'mtime:1', 'Notes/b.md': 'mtime:9'})
    assert moved['status'] == 'refresh'
    assert moved['changed'] == ['Notes/b.md']
    assert moved['attempts'] == 2


def test_a_dropped_dependency_counts_as_a_change(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'])
    fewer = begin(led, inputs={'Notes/a.md': 'mtime:1'})
    assert fewer['status'] == 'refresh'
    assert fewer['changed'] == ['Notes/b.md']


def test_a_failed_run_is_retried_under_its_own_id(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], failed=True, reason='the provider was down')
    retry = begin(led, at=LATER)
    assert retry['run_id'] == first['run_id']
    assert retry['status'] == 'retry'
    assert retry['attempts'] == 2
    assert len(led.runs('weekly review')) == 1


def test_a_slot_already_running_refuses_a_second_begin(tmp_path):
    led = ledger(tmp_path)
    begin(led)
    second = begin(led, at=LATER)
    assert second['status'] == 'refused'
    assert 'already running' in second['reason']
    assert len(led.runs('weekly review')) == 1
    assert led.runs('weekly review')[0]['state'] == 'running'


def test_an_output_cannot_trigger_its_own_workflow(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Notes/a.md'])
    looped = begin(led, at=NEXT_HOUR, inputs={'Notes/a.md': 'mtime:3'})
    assert looped['status'] == 'refused'
    assert 'Notes/a.md' in looped['reason']
    assert 'its own output' in looped['reason']
    assert len(led.runs('weekly review')) == 1


def test_a_slot_missed_while_the_app_was_closed_is_a_new_run(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'])
    catch_up = begin(led, at=NEXT_HOUR)
    assert catch_up['status'] == 'new'
    assert catch_up['run_id'] != first['run_id']
    assert [run['run_id'] for run in led.runs('weekly review')] == [first['run_id'],
                                                                    catch_up['run_id']]


def test_an_unreadable_record_refuses_rather_than_reading_as_no_runs(tmp_path):
    led = ledger(tmp_path)
    led.root.mkdir(parents=True, exist_ok=True)
    led.path('weekly review').write_text('{not json', encoding='utf-8')
    with pytest.raises(RecurringError) as caught:
        begin(led)
    assert 'not an empty ledger' in str(caught.value)


def test_a_finished_run_is_not_rewritten_and_an_unknown_one_is_refused(tmp_path):
    led = ledger(tmp_path)
    with pytest.raises(RecurringError):
        led.finish('weekly review', '2026-10-21T08:00Z')
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'],
               usage={'requests': 3, 'usd': 0.0015})
    with pytest.raises(RecurringError):
        led.finish('weekly review', first['run_id'], outputs=['Summaries/other.md'])
    held = led.runs('weekly review')[0]
    assert held['outputs'] == ['Summaries/week.md']
    assert held['usage'] == {'requests': 3, 'usd': 0.0015}
    assert held['state'] == 'completed'


def test_two_definitions_keep_their_own_records(tmp_path):
    led = ledger(tmp_path)
    one = begin(led, definition='weekly review')
    two = begin(led, definition='inbox triage')
    assert one['status'] == 'new' and two['status'] == 'new'
    assert led.path('weekly review') != led.path('inbox triage')
    assert len(led.runs('weekly review')) == 1 and len(led.runs('inbox triage')) == 1
    json.loads(led.path('weekly review').read_text(encoding='utf-8'))


def test_an_output_a_refresh_superseded_still_cannot_trigger_the_workflow(tmp_path):
    """The gate's own reproduction: a refresh replaces the slot's outputs, and provenance is
    cumulative, so the path the earlier attempt wrote is still refused as an input."""
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Summaries/old.md'])
    refresh = begin(led, inputs={'Notes/a.md': 'mtime:5'})
    assert refresh['status'] == 'refresh'
    led.finish('weekly review', refresh['run_id'], attempt=refresh['attempts'], outputs=['Summaries/new.md'])
    looped = begin(led, at=NEXT_HOUR, inputs={'Summaries/old.md': 'mtime:1'})
    assert looped['status'] == 'refused'
    assert 'Summaries/old.md' in looped['reason']
    assert led.written('weekly review') == ['Summaries/new.md', 'Summaries/old.md']


def test_a_run_state_this_ledger_does_not_write_refuses_rather_than_authorizing_a_retry(tmp_path):
    """The gate's other reproduction: an unknown state reads as "not running, not completed" and
    used to fall through to a retry, so a corrupt record became permission to run again."""
    led = ledger(tmp_path)
    led.root.mkdir(parents=True, exist_ok=True)
    led.path('weekly review').write_text(json.dumps({
        'definition': 'weekly review',
        'runs': {'2026-10-21T08:00Z': {'state': 'completd', 'attempts': 1,
                                       'inputs': {}, 'outputs': []}}}), encoding='utf-8')
    with pytest.raises(RecurringError) as caught:
        begin(led)
    assert 'completd' in str(caught.value)
    assert 'nothing was started' in str(caught.value)


def test_a_record_whose_fields_are_the_wrong_shape_is_refused(tmp_path):
    led = ledger(tmp_path)
    led.root.mkdir(parents=True, exist_ok=True)
    for broken in ({'state': 'completed', 'attempts': 1, 'inputs': [], 'outputs': []},
                   {'state': 'completed', 'attempts': 1, 'inputs': {}, 'outputs': 'a.md'},
                   {'state': 'completed', 'attempts': 'twice', 'inputs': {}, 'outputs': []}):
        led.path('weekly review').write_text(json.dumps({
            'definition': 'weekly review',
            'runs': {'2026-10-21T08:00Z': broken}}), encoding='utf-8')
        with pytest.raises(RecurringError) as caught:
            begin(led)
        assert 'nothing was started' in str(caught.value)


def test_a_ledger_written_before_provenance_existed_keeps_its_outputs(tmp_path):
    """The gate's second-round reproduction: a record from the previous format has no `written`,
    so its outputs live only on the run record — and replacing that record on a refresh used to
    drop the only evidence of what the workflow wrote."""
    led = ledger(tmp_path)
    led.root.mkdir(parents=True, exist_ok=True)
    led.path('weekly review').write_text(json.dumps({
        'definition': 'weekly review',
        'runs': {'2026-10-21T08:00Z': {
            'slot': '2026-10-21T08:00Z', 'state': 'completed',
            'inputs': {'Notes/a.md': '0' * 16, 'Notes/b.md': '1' * 16},
            'outputs': ['Summaries/old.md'], 'attempts': 1, 'started': MORNING,
            'finished': MORNING, 'usage': None, 'reason': ''}}}), encoding='utf-8')
    refresh = begin(led)                                   # both revisions moved
    assert refresh['status'] == 'refresh'
    led.finish('weekly review', refresh['run_id'], attempt=refresh['attempts'], outputs=['Summaries/new.md'])
    assert led.written('weekly review') == ['Summaries/new.md', 'Summaries/old.md']
    looped = begin(led, at=NEXT_HOUR, inputs={'Summaries/old.md': 'mtime:1'})
    assert looped['status'] == 'refused'
    assert 'Summaries/old.md' in looped['reason']


def test_a_new_source_widens_the_refresh_to_every_output(tmp_path):
    """The handoff's own warning: a source that was never read can change a synthesis across
    notes whose own revisions did not move, so a set change is not a revision change and must
    not be reported as one."""
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'])
    wider = begin(led, inputs={'Notes/a.md': 'mtime:1', 'Notes/b.md': 'mtime:2',
                               'Notes/c.md': 'mtime:7'})
    assert wider['status'] == 'refresh'
    assert wider['scope'] == 'full'
    assert wider['added'] == ['Notes/c.md']
    assert wider['removed'] == []
    assert wider['changed'] == ['Notes/c.md']
    assert 'never read' in wider['reason']
    assert led.runs('weekly review')[-1]['scope'] == 'full'


def test_a_revision_on_a_stable_set_stays_a_partial_refresh(tmp_path):
    """The control for the test above: the set is the last run's, one revision moved — here the
    changed-only shortcut is right, and the reading has to say `partial` rather than widening
    every run to a full rebuild."""
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'])
    narrow = begin(led, inputs={'Notes/a.md': 'mtime:1', 'Notes/b.md': 'mtime:9'})
    assert narrow['scope'] == 'partial'
    assert (narrow['added'], narrow['removed']) == ([], [])
    assert narrow['changed'] == ['Notes/b.md']
    assert 'Notes/b.md' in narrow['reason']


def test_a_dropped_source_widens_the_refresh_too(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'])
    fewer = begin(led, inputs={'Notes/a.md': 'mtime:1'})
    assert fewer['status'] == 'refresh'
    assert fewer['scope'] == 'full'
    assert fewer['removed'] == ['Notes/b.md']
    assert (fewer['added'], fewer['changed']) == ([], ['Notes/b.md'])
    assert 'no longer' in fewer['reason']


def test_a_full_refresh_rebuilds_outputs_from_unchanged_inputs(tmp_path):
    """The person's switch: unchanged inputs are not a guarantee, so an asked-for full refresh is
    a refresh even when the ledger's own arithmetic sees nothing — and the same call without it
    still owes nothing."""
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'])
    assert begin(led, at=LATER)['status'] == 'unchanged'
    forced = begin(led, at=LATER, full=True)
    assert forced['status'] == 'refresh'
    assert forced['scope'] == 'full'
    assert forced['changed'] == []
    assert forced['attempts'] == 2
    assert 'asked for' in forced['reason']


def test_a_full_refresh_cannot_bypass_the_loop_or_in_flight_refusals(tmp_path):
    """A switch that widens the work must not widen the permission: both refusals are read before
    the refresh is decided, so `full=True` cannot start a run the ledger would otherwise stop."""
    led = ledger(tmp_path)
    first = begin(led)
    assert begin(led, at=LATER, full=True)['status'] == 'refused'       # still running
    led.finish('weekly review', first['run_id'], outputs=['Summaries/week.md'])
    looped = begin(led, at=LATER, full=True, inputs={'Summaries/week.md': 'mtime:1'})
    assert looped['status'] == 'refused'
    assert 'own output' in looped['reason']
    assert looped['scope'] == 'none'


def test_a_ceiling_defers_a_run_and_writes_nothing(tmp_path):
    led = ledger(tmp_path)
    assert begin(led, definition='one')['status'] == 'new'
    assert begin(led, definition='two')['status'] == 'new'
    third = begin(led, definition='three', caps={'running': 2})
    assert third['status'] == 'deferred'
    assert (third['in_flight'], third['ceiling']) == (2, 2)
    assert 'at most 2 at once' in third['reason']
    assert led.runs('three') == []          # nothing written, so the slot is still owed
    led.finish('one', begin(led, definition='one', at=LATER)['run_id'])
    retried = begin(led, definition='three', caps={'running': 2})
    assert retried['status'] == 'new' and retried['attempts'] == 1


def test_a_slot_that_owes_nothing_is_unchanged_even_under_a_full_ledger(tmp_path):
    led = ledger(tmp_path)
    assert begin(led, definition='busy')['status'] == 'new'
    done = begin(led)
    led.finish('weekly review', done['run_id'], outputs=['Summaries/week.md'])
    quiet = begin(led, at=LATER, caps={'running': 1})   # one run in flight, ceiling one
    assert quiet['status'] == 'unchanged'
    assert quiet['changed'] == []


def test_priority_is_recorded_and_a_deferral_names_both_priorities(tmp_path):
    led = ledger(tmp_path)
    low = begin(led, definition='nightly index', priority=1)
    assert low['status'] == 'new'
    blocked = begin(led, definition='weekly review', priority=9, caps={'running': 1})
    assert blocked['status'] == 'deferred'
    assert blocked['priority'] == 9
    assert "'nightly index' at priority 1" in blocked['reason']
    assert led.runs('nightly index')[0]['priority'] == 1


def test_a_cap_it_does_not_enforce_is_refused_rather_than_ignored(tmp_path):
    led = ledger(tmp_path)
    with pytest.raises(RecurringError):
        begin(led, caps={'tokens': 1000})
    with pytest.raises(RecurringError):
        begin(led, caps={'running': 0})
    with pytest.raises(RecurringError):
        begin(led, priority='high')
    assert led.runs('weekly review') == []


# --- increment 7, third slice: a run whose writer died is reconciled, not left in flight ---

TEN_MINUTES = MORNING + 600          # 08:50Z, still inside the 08:00 window
THREE_HOURS = MORNING + 3 * 3600     # 11:40Z


def test_a_run_that_died_in_flight_is_reconciled_and_its_slot_owes_a_retry(tmp_path):
    led = ledger(tmp_path)
    crashed = begin(led)
    assert crashed['status'] == 'new'
    # the process died here: finish() is never called.  Six hundred seconds later the machine is
    # back and the caller reconciles with a sixty-second window.
    swept = led.reconcile(TEN_MINUTES, stale_after=60)
    assert [(run['definition'], run['run_id']) for run in swept] == \
        [('weekly review', crashed['run_id'])]
    assert swept[0]['silent'] == 600
    assert 'No heartbeat for 600 seconds' in swept[0]['reason']
    assert led.in_flight() == []
    retry = begin(led, at=LATER)
    assert retry['run_id'] == crashed['run_id']
    assert retry['status'] == 'retry' and retry['attempts'] == 2


def test_a_run_that_is_still_reporting_is_left_alone_and_the_window_is_strict(tmp_path):
    led = ledger(tmp_path)
    live = begin(led)
    led.heartbeat('weekly review', live['run_id'], at=MORNING + 30)
    # exactly the window of silence is not yet grounds to declare it dead
    assert led.reconcile(MORNING + 90, stale_after=60) == []
    assert [run['run_id'] for run in led.in_flight()] == [live['run_id']]
    # one second past the window is
    swept = led.reconcile(MORNING + 91, stale_after=60)
    assert [run['silent'] for run in swept] == [61]


def test_reconcile_never_rewrites_a_finished_run_and_invents_no_usage(tmp_path):
    led = ledger(tmp_path)
    done = begin(led)
    led.finish('weekly review', done['run_id'], outputs=['Summaries/week.md'],
               usage={'usd': 0.002})
    assert led.reconcile(THREE_HOURS, stale_after=60) == []
    kept = led.runs('weekly review')[0]
    assert kept['state'] == 'completed' and kept['usage'] == {'usd': 0.002}
    interrupted = begin(led, inputs={'Notes/a.md': 'mtime:9'})
    led.reconcile(THREE_HOURS, stale_after=60)
    dead = [run for run in led.runs('weekly review') if run['run_id'] == interrupted['run_id']][0]
    assert dead['state'] == 'failed' and dead['usage'] is None


def test_a_crashed_run_stops_holding_a_ceiling_slot_once_it_is_reconciled(tmp_path):
    led = ledger(tmp_path)
    begin(led, definition='nightly index')
    blocked = begin(led, at=MORNING, definition='weekly review', caps={'running': 1})
    assert blocked['status'] == 'deferred'
    led.reconcile(THREE_HOURS, stale_after=60)
    allowed = begin(led, at=THREE_HOURS, definition='weekly review', caps={'running': 1})
    assert allowed['status'] == 'new'


def test_heartbeat_refuses_a_run_that_is_not_running(tmp_path):
    led = ledger(tmp_path)
    with pytest.raises(RecurringError):
        led.heartbeat('weekly review', '2026-10-21T08:00Z', at=MORNING)
    run = begin(led)
    led.finish('weekly review', run['run_id'])
    with pytest.raises(RecurringError):
        led.heartbeat('weekly review', run['run_id'], at=MORNING + 60)
    with pytest.raises(RecurringError):
        led.reconcile(MORNING + 60, stale_after=-1)


def test_an_explicit_null_heartbeat_is_read_at_the_start_rather_than_skipped(tmp_path):
    """The gate's P2: `.get('heartbeat', started)` skipped a record whose heartbeat was written
    as an explicit null, so the sweep preserved the very deadlock it exists to end."""
    led = ledger(tmp_path)
    crashed = begin(led)
    path = led.path('weekly review')
    data = json.loads(path.read_text())
    data['runs'][crashed['run_id']]['heartbeat'] = None
    path.write_text(json.dumps(data))
    swept = led.reconcile(TEN_MINUTES, stale_after=60)
    assert [(run['run_id'], run['silent']) for run in swept] == [(crashed['run_id'], 600)]
    assert led.in_flight() == []
    assert begin(led, at=LATER)['status'] == 'retry'


def test_a_running_record_with_no_clock_at_all_is_refused_by_name(tmp_path):
    led = ledger(tmp_path)
    run = begin(led)
    path = led.path('weekly review')
    data = json.loads(path.read_text())
    data['runs'][run['run_id']].pop('started')
    data['runs'][run['run_id']]['heartbeat'] = None
    path.write_text(json.dumps(data))
    with pytest.raises(RecurringError) as exc:
        led.reconcile(TEN_MINUTES, stale_after=60)
    assert 'no usable start or heartbeat' in str(exc.value)
    with pytest.raises(RecurringError):
        led.in_flight()


# --- increment 7, fourth slice: a cost ceiling summed over its own window ---


def test_a_cost_ceiling_defers_the_slot_once_the_window_has_spent_it(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], usage={'tokens': 12000, 'usd': 0.02})
    inside = begin(led, at=NEXT_HOUR, budget={'tokens': 20000, 'window': 'day'})
    assert inside['status'] == 'new', inside          # 12 000 of 20 000: there is still room
    led.finish('weekly review', inside['run_id'], usage={'tokens': 9000})
    over = begin(led, at=NEXT_HOUR + 3600, budget={'tokens': 20000, 'window': 'day'})
    assert over['status'] == 'deferred'
    assert over['spent'] == {'tokens': 21000}         # counted, never clamped to the ceiling
    assert over['cap'] == {'tokens': 20000}
    assert over['budget_window'] == '2026-10-21T00:00Z'
    assert '21000 tokens' in over['reason']
    assert len(led.runs('weekly review')) == 2        # the deferred slot wrote nothing


def test_the_ceiling_is_summed_per_window_and_not_over_the_ledgers_lifetime(tmp_path):
    led = ledger(tmp_path)
    first = begin(led, at=MORNING)
    led.finish('weekly review', first['run_id'], usage={'usd': 0.05})
    today = begin(led, at=NEXT_HOUR, budget={'usd': 0.05, 'window': 'day'})
    assert today['status'] == 'deferred'
    tomorrow = begin(led, at=MORNING + 86400, budget={'usd': 0.05, 'window': 'day'})
    assert tomorrow['status'] == 'new'
    assert tomorrow['run_id'] == '2026-10-22T08:00Z'


def test_a_run_with_no_figure_for_the_capped_key_defers_rather_than_counting_as_free(tmp_path):
    """The direction that matters is spending money the caller believes is bounded, so a window
    holding spend nobody measured defers the slot — and the deferral is the window's, not the
    ledger's, so the next window starts clean."""
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], usage={'requests': 3})
    held = begin(led, at=NEXT_HOUR, budget={'tokens': 1000, 'window': 'day'})
    assert held['status'] == 'deferred'
    assert held['unmeasured'] == [first['run_id']]
    assert 'no tokens figure' in held['reason']
    assert len(led.runs('weekly review')) == 1
    tomorrow = begin(led, at=MORNING + 86400, budget={'tokens': 1000, 'window': 'day'})
    assert tomorrow['status'] == 'new'


def test_a_run_still_in_flight_is_not_in_the_sum_and_other_usage_keys_are_ignored(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], usage={'requests': 40, 'tokens': 5000})
    live = begin(led, at=NEXT_HOUR, budget={'tokens': 6000, 'window': 'day'})
    assert live['status'] == 'new'
    # The run it started is in flight, so its spend is not known yet and is not counted either.
    after = begin(led, at=NEXT_HOUR + 3600, budget={'tokens': 6000, 'window': 'day'})
    assert after['status'] == 'new'


def test_a_slot_that_owes_nothing_is_still_unchanged_under_a_spent_budget(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], usage={'tokens': 5000})
    quiet = begin(led, at=LATER, budget={'tokens': 5000, 'window': 'day'})
    assert quiet['status'] == 'unchanged'
    assert quiet['outputs'] == []


def test_a_budget_without_a_window_or_with_an_unknown_figure_is_refused(tmp_path):
    led = ledger(tmp_path)
    for bad in ({'tokens': 10}, {'tokens': 10, 'window': 'fortnight'},
                {'requests': 3, 'window': 'day'}, {'window': 'day'},
                {'tokens': -1, 'window': 'day'}, {'tokens': 10, 'window': 'day', 'spend': 1}):
        with pytest.raises(RecurringError):
            begin(led, budget=bad)
    assert led.runs('weekly review') == []


def test_every_attempt_in_a_slot_counts_against_the_window(tmp_path):
    """The gate's first finding, as its own reproduction: a refresh replaced the previous
    attempt's `usage`, so two attempts spent 120 tokens while the window read 60 — a ceiling
    defeated by refreshing."""
    led = ledger(tmp_path)
    statuses = []
    for moved in range(3):
        run = begin(led, inputs={'Notes/a.md': f'mtime:{moved}'},
                    budget={'tokens': 100, 'window': 'day'})
        statuses.append(run['status'])
        if run['status'] != 'deferred':
            led.finish('weekly review', run['run_id'], attempt=run['attempts'], usage={'tokens': 60})
    assert statuses == ['new', 'refresh', 'deferred']
    held = led.runs('weekly review')[0]
    assert [entry['usage'] for entry in held['attempts_usage']] == [{'tokens': 60}, {'tokens': 60}]
    assert held['usage'] == {'tokens': 60}          # still the last attempt's figure


def test_a_running_refresh_still_counts_the_attempts_that_finished(tmp_path):
    """The gate's round-two reproduction: a refresh replaces the slot's record with its attempt
    history, and skipping a running record dropped the spend that history carried."""
    led = ledger(tmp_path)
    early = begin(led, at=MORNING)
    led.finish('weekly review', early['run_id'], usage={'tokens': 60})
    later = begin(led, at=NEXT_HOUR, inputs={'Notes/a.md': 'mtime:9'})
    led.finish('weekly review', later['run_id'], usage={'tokens': 60})
    refreshed = begin(led, at=MORNING, inputs={'Notes/a.md': 'mtime:5'})
    assert refreshed['status'] == 'refresh'          # the early slot runs again
    held = begin(led, at=NEXT_HOUR + 3600, budget={'tokens': 100, 'window': 'day'})
    assert held['status'] == 'deferred'
    assert held['spent'] == {'tokens': 120}


def test_a_non_finite_usage_figure_is_unmeasured_rather_than_free(tmp_path):
    """The gate's second finding: NaN passes `<`/`>=`, so a sum holding one never crossed the
    ceiling and the slot was admitted."""
    led = ledger(tmp_path)
    first = begin(led)
    led.finish('weekly review', first['run_id'], usage={'tokens': float('nan')})
    held = begin(led, at=NEXT_HOUR, budget={'tokens': 100, 'window': 'day'})
    assert held['status'] == 'deferred'
    assert held['unmeasured'] == [first['run_id']]
    with pytest.raises(RecurringError):
        begin(led, at=NEXT_HOUR + 3600, budget={'tokens': float('inf'), 'window': 'day'})


def test_an_interrupted_run_defers_its_window_rather_than_reading_as_free(tmp_path):
    led = ledger(tmp_path)
    live = begin(led)
    swept = led.reconcile(MORNING + 600, stale_after=60)
    assert [run['run_id'] for run in swept] == [live['run_id']]
    held = begin(led, at=LATER, budget={'tokens': 100, 'window': 'day'})
    assert held['status'] == 'deferred'
    assert held['unmeasured'] == [live['run_id']]


# --- checkpoints: where a run got to, for the attempt that replaces it -------------


def test_a_checkpoint_records_where_a_running_run_got_to_and_a_second_reader_sees_it(tmp_path):
    """Progress lives on the run record, not in the writer's memory.

    The second `RunLedger` below is a different instance over the same directory — which is what a
    restarted process is, and the only reading that shows the mark was written rather than kept.
    """
    led = ledger(tmp_path)
    started = begin(led)
    mark = led.checkpoint('weekly review', started['run_id'], stage='gathering',
                          at=MORNING + 60, note='4 of 9 notes read',
                          done=['Drafts/week-notes.md'])
    assert mark['state'] == 'running'          # a checkpoint is progress, not an outcome
    assert mark['attempts'] == 1
    assert mark['dropped'] == 0
    restarted = ledger(tmp_path).runs('weekly review')[0]
    assert restarted['state'] == 'running'
    assert [(m['stage'], m['note'], m['done'], m['at']) for m in restarted['checkpoints']] == [
        ('gathering', '4 of 9 notes read', ['Drafts/week-notes.md'], MORNING + 60)]
    # Progress stays running, but paths already written must enter loop provenance.
    assert restarted['outputs'] == []
    assert ledger(tmp_path).written('weekly review') == ['Drafts/week-notes.md']


def test_a_settled_run_refuses_a_checkpoint_and_is_not_rewritten(tmp_path):
    led = ledger(tmp_path)
    started = begin(led)
    led.finish('weekly review', started['run_id'], outputs=['Summaries/week.md'])
    with pytest.raises(RecurringError):
        led.checkpoint('weekly review', started['run_id'], stage='late', at=LATER)
    held = ledger(tmp_path).runs('weekly review')[0]
    assert held['state'] == 'completed'
    assert held['outputs'] == ['Summaries/week.md']
    assert held.get('checkpoints') == []        # the refused mark was not recorded


def test_a_checkpoint_for_a_run_the_ledger_does_not_hold_is_refused(tmp_path):
    led = ledger(tmp_path)
    begin(led)
    with pytest.raises(RecurringError):
        led.checkpoint('weekly review', '1999-01-01T00:00Z', stage='gathering')


def test_a_checkpoint_is_evidence_of_life_so_a_sweep_does_not_retire_the_run(tmp_path):
    """A run that checkpoints inside the window is working, not dead.

    The mark writes the same `heartbeat` clock `_last_seen` reads, so a sweep measures silence
    from the checkpoint rather than from the start — one reading of liveness, two writers.
    """
    led = ledger(tmp_path)
    started = begin(led)
    led.checkpoint('weekly review', started['run_id'], stage='gathering', at=MORNING + 600)
    assert led.reconcile(MORNING + 700, stale_after=15 * 60) == []
    assert ledger(tmp_path).runs('weekly review')[0]['state'] == 'running'
    # ...and the silence that does expire counts from the checkpoint, not from the start.
    swept = led.reconcile(MORNING + 600 + 15 * 60 + 1, stale_after=15 * 60)
    assert [run['run_id'] for run in swept] == [started['run_id']]
    assert swept[0]['silent'] == 15 * 60 + 1


def test_only_the_newest_checkpoints_are_kept_and_the_drop_is_reported(tmp_path):
    led = ledger(tmp_path)
    started = begin(led)
    marks = [led.checkpoint('weekly review', started['run_id'], stage=f'step {step}',
                            at=MORNING + step) for step in range(KEEP_CHECKPOINTS + 3)]
    # Each reply reports what *that* call dropped; the ledger keeps the newest KEEP_CHECKPOINTS.
    assert [mark['dropped'] for mark in marks] == [0] * KEEP_CHECKPOINTS + [1, 1, 1]
    kept = ledger(tmp_path).runs('weekly review')[0]['checkpoints']
    assert len(kept) == KEEP_CHECKPOINTS
    assert kept[0]['stage'] == 'step 3'        # the three oldest are the ones that went
    assert kept[-1]['stage'] == f'step {KEEP_CHECKPOINTS + 2}'


def test_a_retry_carries_the_interrupted_attempts_checkpoints_instead_of_starting_blank(tmp_path):
    """The case the feature exists for: the writer died, so the retry replaces the slot's record.

    A `begin` that dropped the marks would lose exactly the progress a resume reads.
    """
    led = ledger(tmp_path)
    interrupted = begin(led)
    led.checkpoint('weekly review', interrupted['run_id'], stage='gathering', at=MORNING + 60,
                   done=['Drafts/a.md'])
    swept = led.reconcile(MORNING + 3600, stale_after=60)     # the writer stopped answering
    assert [run['run_id'] for run in swept] == [interrupted['run_id']]
    resumed = begin(led, at=LATER)                            # same slot, second attempt
    assert resumed['status'] == 'retry'
    assert resumed['attempts'] == 2
    assert resumed['resume']['interrupted_attempt'] == 1
    assert resumed['resume']['stage'] == 'gathering'
    assert [mark['done'] for mark in resumed['resume']['checkpoints']] == [['Drafts/a.md']]
    held = ledger(tmp_path).runs('weekly review')[0]
    assert held['state'] == 'running' and held['attempts'] == 2
    assert [(mark['attempt'], mark['stage']) for mark in held['checkpoints']] == [
        (1, 'gathering')]                                    # the mark names the attempt it was


def test_a_fresh_run_answers_resume_as_nothing_rather_than_an_empty_object(tmp_path):
    """`resume` is a fact about a retry, so a new slot says None — an empty dict would read as a
    resume with no progress and let a host treat 'nothing carried' as 'carried nothing'."""
    led = ledger(tmp_path)
    first = begin(led)
    assert first['status'] == 'new'
    assert first['resume'] is None


def test_a_bare_string_of_done_paths_is_refused_rather_than_recorded_per_character(tmp_path):
    led = ledger(tmp_path)
    started = begin(led)
    with pytest.raises(RecurringError):
        led.checkpoint('weekly review', started['run_id'], done='Drafts/week.md')
    held = ledger(tmp_path).runs('weekly review')[0]
    assert held.get('checkpoints') == []        # the refused call wrote nothing


def test_a_record_whose_checkpoints_cannot_be_read_is_refused_by_name(tmp_path):
    """A resume reads these as where the work got to, so a malformed mark is not skipped past."""
    led = ledger(tmp_path)
    started = begin(led)
    led.checkpoint('weekly review', started['run_id'], stage='gathering', at=MORNING + 60)
    path = led.path('weekly review')
    data = json.loads(path.read_text(encoding='utf-8'))
    data['runs'][started['run_id']]['checkpoints'] = [{'stage': 'gathering'}]
    path.write_text(json.dumps(data), encoding='utf-8')
    with pytest.raises(RecurringError) as refused:
        ledger(tmp_path).runs('weekly review')
    assert 'checkpoints' in str(refused.value)


@pytest.mark.parametrize('inputs', [
    {'Notes/a.md': 'changed', 'Notes/b.md': 'mtime:2'},
    {'Notes/a.md': 'mtime:1'},
    {'Notes/a.md': 'mtime:1', 'Notes/b.md': 'mtime:2', 'Notes/c.md': 'new'},
])
def test_changed_retry_dependencies_invalidate_checkpoint_progress(tmp_path, inputs):
    led = ledger(tmp_path)
    first = begin(led)
    led.checkpoint('weekly review', first['run_id'], stage='old-input-draft',
                   done=['Drafts/partial.md'])
    led.finish('weekly review', first['run_id'], failed=True)
    retry = begin(led, inputs=inputs)
    assert retry['status'] == 'retry'
    assert retry['resume'] is None
    assert led.runs('weekly review')[0]['checkpoints'] == []
    assert led.written('weekly review') == ['Drafts/partial.md']


def test_refresh_does_not_seed_a_later_retry_with_old_checkpoints(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.checkpoint('weekly review', first['run_id'], stage='finished-old-version')
    led.finish('weekly review', first['run_id'])
    refresh = begin(led, full=True)
    led.finish('weekly review', refresh['run_id'], failed=True, attempt=refresh['attempts'])
    assert begin(led)['resume'] is None


def test_checkpoint_outputs_survive_crash_eviction_and_old_record_migration(tmp_path):
    led = ledger(tmp_path)
    first = begin(led)
    led.checkpoint('weekly review', first['run_id'], stage='written', done=['Drafts/partial.md'], at=MORNING)
    # Simulate an older file: checkpoint paths were not yet added to cumulative provenance.
    data = json.loads(led.path('weekly review').read_text())
    data['written'] = []
    led.path('weekly review').write_text(json.dumps(data))
    # Reading an old file must recover provenance before the next checkpoint evicts its mark.
    for step in range(KEEP_CHECKPOINTS):
        led.checkpoint('weekly review', first['run_id'], stage=f'step-{step}', at=MORNING+step)
    led.reconcile(MORNING + 1800, stale_after=1200)
    loop = begin(led, at=NEXT_HOUR, inputs={'Drafts/partial.md': 'new'})
    assert loop['status'] == 'refused'
    assert led.written('weekly review') == ['Drafts/partial.md']


@pytest.mark.parametrize('mutation', ['finish', 'heartbeat', 'checkpoint'])
@pytest.mark.parametrize('stale_attempt', [1, None, True])
def test_stale_attempt_cannot_mutate_a_replacement(tmp_path, mutation, stale_attempt):
    led = ledger(tmp_path)
    first = begin(led)
    led.reconcile(MORNING + 600, stale_after=60)
    retry = begin(led, at=LATER)
    before = led.path('weekly review').read_bytes()
    args = {} if stale_attempt is None else {'attempt': stale_attempt}
    with pytest.raises(RecurringError, match='attempt'):
        getattr(led, mutation)('weekly review', first['run_id'], **args)
    assert led.path('weekly review').read_bytes() == before
    getattr(led, mutation)('weekly review', retry['run_id'], attempt=retry['attempts'])


def test_explicit_occurrences_deduplicate_across_clock_windows_without_merging_neighbours(tmp_path):
    led = ledger(tmp_path)
    first = begin(led, occurrence='schedule:08:00')
    led.finish('weekly review', first['run_id'])
    adjacent = begin(led, occurrence='schedule:08:15')
    assert adjacent['status'] == 'new'
    led.finish('weekly review', adjacent['run_id'])
    catchup = begin(led, at=NEXT_HOUR, occurrence='schedule:08:00')
    assert catchup['status'] == 'unchanged'
    manual = begin(led, occurrence='manual:click-1')
    assert manual['status'] == 'new'
    assert len(led.runs('weekly review')) == 3


def test_admission_exposes_remaining_period_allowance_without_resetting_attempt_spend(tmp_path):
    ledger = RunLedger(tmp_path)
    at = 1792540800
    first = ledger.begin('remaining', at, 'day', {}, budget={'tokens': 100, 'window': 'day'}, occurrence='one')
    assert first['remaining'] == {'tokens': 100}
    ledger.finish('remaining', first['run_id'], usage={'tokens': 40})
    second = ledger.begin('remaining', at + 1, 'day', {}, budget={'tokens': 100, 'window': 'day'}, occurrence='two')
    assert second['remaining'] == {'tokens': 60}
