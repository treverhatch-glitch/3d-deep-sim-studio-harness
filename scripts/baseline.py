#!/usr/bin/env python3
"""baseline.py <folder with the studio's .studio files> [out.json]

The measuring script for the harness overhaul plan. It reads the studio's own event log (every events*.jsonl file,
unfiltered) and milestones.json, and prints the baseline. It was written before any result was seen, from the events'
field names only, and is not to be changed afterwards: a later run on newer logs must use this same file (its SHA-256
is printed in the plan). Python 3, no packages. Days are Bangkok days (UTC+7).

DEFINITIONS (fixed here, before the numbers)
 A. Landed task: a task id in `meta.lanes` of `task.train.landed` (web train) or `task.train.unity.landed` (engine
    train). One landing = one (task, train) pair.
 B. Hand-in to landed: from the task's first `task.train.queued` / `task.train.unity.queued` event after its previous
    landing on that track, to the landing.
 C. Land run: one `engine.land` event. Started = status pass, red or error. Refused and not-run are counted apart.
 D. Wrongly handed back (a lower bound): a train "dropped" a task for a red it blamed on the lane (land run red, rules
    check, compile check; web: any drop), and the task later landed with the SAME branch head it had when dropped.
    A changed head is not counted, although merging the target into a lane also changes the head: so this undercounts.
 E. Lost train hours: wall time of engine trains (start to done, cancelled or error) that landed nothing, by cause, the
    cause read from the train's own events in a fixed order (see cause_of_train).
 F. Step-in: a `decision`, a train cancel, a train hold, a `beta.use`, a `delegation.used` or an `approval.*` event,
    classed by who acted (owner in person, an agent acting for the owner, an agent on its own authority).
 G. Cost: `meta.costUsd` of `agent.session.end` events (the harness's own estimate; not a bill).
 H. Game: what the records hold about the game itself: milestone criteria marked met, playtest builds made, visual
    passes and fails, bugs found by a play.
"""
import collections
import glob
import hashlib
import json
import os
import re
import statistics
import sys
from datetime import datetime, timedelta, timezone

ICT = timezone(timedelta(hours=7))
BLAME = ('land red', 'rules check', 'compile')


def ts(e):
    return datetime.fromisoformat(e['ts'].replace('Z', '+00:00'))


def day(e):
    return ts(e).astimezone(ICT).date().isoformat()


def hours(a, b):
    return (b - a).total_seconds() / 3600.0


def stats(xs):
    xs = sorted(xs)
    if not xs:
        return {'n': 0}
    q = lambda p: xs[min(len(xs) - 1, int(p * len(xs)))]
    return {'n': len(xs), 'median': round(statistics.median(xs), 2), 'p75': round(q(0.75), 2), 'p90': round(q(0.90), 2),
            'mean': round(sum(xs) / len(xs), 2), 'max': round(xs[-1], 2)}


def load(folder):
    files = sorted(glob.glob(os.path.join(folder, 'events-*.jsonl'))) + [os.path.join(folder, 'events.jsonl')]
    ev, bad = [], 0
    for f in files:
        if not os.path.exists(f):
            continue
        with open(f, encoding='utf-8', errors='replace') as fh:
            for line in fh:
                if not line.strip():
                    continue
                try:
                    e = json.loads(line)
                    e['meta'] = e.get('meta') or {}
                    e['_t'] = ts(e)
                    ev.append(e)
                except Exception:
                    bad += 1
    ev.sort(key=lambda e: e['_t'])
    return ev, bad, [os.path.basename(f) for f in files if os.path.exists(f)]


def drop_kind(msg):
    m = msg or ''
    if 'the land command is red' in m:
        return 'land red'
    if 'conflicts with the target' in m or 'main changed files this lane changed too' in m:
        return 'conflict'
    if 'the rules check' in m or 'first tests of the rules check' in m:
        return 'rules check'
    if 'does not compile' in m or 'the compile check' in m:
        return 'compile'
    if 'has no commits' in m:
        return 'empty lane'
    return 'other'


def actor_class(e):
    m = e['meta']
    text = ' '.join(str(x) for x in (m.get('as'), m.get('why'), m.get('permission'), m.get('standIn'), m.get('via'),
                                     m.get('recordedBy'), e.get('msg')))
    if m.get('as') == 'person':
        return 'owner in person'
    if re.search(r'for Hatch|act-as-owner|permission|delegation|beta|owner proxy|proxy|recorded by', text, re.I):
        return 'agent acting for the owner'
    if str(m.get('by') or e.get('agent')) == 'hatch':
        return 'owner in person'
    return 'agent on its own authority'


def cause_of_train(types, drops, cancelled, errored):
    if types & {'task.train.unity.waiting_target', 'task.train.unity.target_red_task', 'task.train.unity.known_red'}:
        return 'the target itself was red'
    if cancelled:
        return 'cancelled by a person or the overseer'
    if errored:
        return 'the train itself failed (error)'
    kinds = {drop_kind(d['msg']) for d in drops}
    if 'land red' in kinds:
        return 'land run red, lanes handed back'
    if kinds & {'rules check', 'compile'}:
        return 'refused before the land run (rules or compile)'
    if 'conflict' in kinds:
        return 'merge conflicts with the target'
    if kinds:
        return 'lanes dropped for other reasons'
    if 'task.train.unity.deferred' in types or 'task.train.unity.held' in types:
        return 'every lane deferred or held'
    return 'no cause recorded'


def main():
    folder = sys.argv[1]
    ev, bad, files = load(folder)
    by = collections.defaultdict(list)
    for e in ev:
        by[e['type']].append(e)
    days = sorted({day(e) for e in ev})
    all_days = []
    d = datetime.fromisoformat(days[0]).date()
    while d.isoformat() <= days[-1]:
        all_days.append(d.isoformat())
        d += timedelta(days=1)
    out = {'script_sha256': hashlib.sha256(open(__file__, 'rb').read()).hexdigest(), 'files': files,
           'events': len(ev), 'unreadable_lines': bad, 'event_types': len(by),
           'first': ev[0]['ts'], 'last': ev[-1]['ts'], 'days': len(all_days)}

    # versions
    ups = [(e['_t'], e['meta'].get('from'), e['meta'].get('to')) for e in by['upgrade.merged']]
    def version_at(t):
        v = ups[0][1] if ups else 'unknown'
        for (ut, _f, to) in ups:
            if ut <= t:
                v = to
        return v or 'unknown'
    out['upgrades'] = {'count': len(ups), 'list': [[u[0].astimezone(ICT).strftime('%m-%d %H:%M'), u[1], u[2]] for u in ups]}

    # A. landings
    landings = []  # (task, t, track, train)
    for typ, track in (('task.train.landed', 'web'), ('task.train.unity.landed', 'engine')):
        for e in by[typ]:
            for task in e['meta'].get('lanes') or []:
                landings.append((task, e['_t'], track, e['meta'].get('train')))
    landings.sort(key=lambda x: x[1])
    per_day = collections.Counter(l[1].astimezone(ICT).date().isoformat() for l in landings)
    series = [per_day.get(d, 0) for d in all_days]
    out['A_landed'] = {
        'landings': len(landings), 'unique_tasks': len({l[0] for l in landings}),
        'by_track': dict(collections.Counter(l[2] for l in landings)),
        'per_day': stats(series), 'days_with_none': sum(1 for x in series if x == 0),
        'per_day_engine': stats([sum(1 for l in landings if l[2] == 'engine' and l[1].astimezone(ICT).date().isoformat() == d) for d in all_days]),
        'days_with_no_engine_landing': sum(1 for d in all_days if not any(l[2] == 'engine' and l[1].astimezone(ICT).date().isoformat() == d for l in landings)),
        'task_done_events': len(by['task.done']), 'series_by_day': dict(zip(all_days, series))}

    # B. hand-in to landed
    queued = collections.defaultdict(list)  # (task, track) -> [(t, head)]
    for typ, track in (('task.train.queued', 'web'), ('task.train.unity.queued', 'engine')):
        for e in by[typ]:
            if e.get('task'):
                queued[(e['task'], track)].append((e['_t'], e['meta'].get('head')))
    prev_land, waits, no_handin = {}, collections.defaultdict(list), 0
    waits_v = collections.defaultdict(list)
    land_head = {}  # (task, track, t) -> head at landing
    for task, t, track, train in landings:
        q = [x for x in queued[(task, track)] if x[0] <= t and x[0] > prev_land.get((task, track), datetime.min.replace(tzinfo=timezone.utc))]
        if q:
            waits[track].append(hours(q[0][0], t))
            waits_v[(track, version_at(t))].append(hours(q[0][0], t))
            land_head[(task, track, t)] = q[-1][1]
        else:
            no_handin += 1
        prev_land[(task, track)] = t
    out['B_handin_to_landed_hours'] = {'web': stats(waits['web']), 'engine': stats(waits['engine']),
                                       'landings_without_a_queue_event': no_handin,
                                       'engine_by_version': {v: stats(x) for (tr, v), x in sorted(waits_v.items()) if tr == 'engine'}}

    # C. land runs and trains
    runs = by['engine.land']
    st = collections.Counter(e['meta'].get('status') for e in runs)
    started = [e for e in runs if e['meta'].get('status') in ('pass', 'red', 'error')]
    with_lanes = [e for e in started if e['meta'].get('tasks') or e.get('task')]
    alone = [e for e in started if not (e['meta'].get('tasks') or e.get('task'))]
    def stage_of(e):
        for s in e['meta'].get('stages') or []:
            if s.get('status') == 'fail':
                return s.get('name')
        return 'not recorded'
    red = [e for e in started if e['meta'].get('status') == 'red']
    red_stage_h = collections.Counter()
    for e in red:
        red_stage_h[stage_of(e)] += (e['meta'].get('ms') or 0) / 3600000.0
    def rate(xs):
        p = sum(1 for e in xs if e['meta'].get('status') == 'pass')
        return {'started': len(xs), 'passed': p, 'pass_share': round(p / len(xs), 3) if xs else None}
    out['C_land_runs'] = {
        'by_status': dict(st), 'all': rate(started), 'with_lanes': rate(with_lanes), 'target_alone': rate(alone),
        'hours_all': round(sum((e['meta'].get('ms') or 0) for e in started) / 3600000.0, 1),
        'hours_red': round(sum((e['meta'].get('ms') or 0) for e in red) / 3600000.0, 1),
        'red_runs_by_failing_stage': dict(collections.Counter(stage_of(e) for e in red)),
        'red_hours_by_failing_stage': {k: round(v, 1) for k, v in red_stage_h.items()},
        'pass_minutes': stats([(e['meta'].get('ms') or 0) / 60000.0 for e in started if e['meta'].get('status') == 'pass' and e['meta'].get('ms')]),
        'by_version': {}}
    vr = collections.defaultdict(list)
    for e in with_lanes:
        vr[version_at(e['_t'])].append(e)
    out['C_land_runs']['by_version'] = {v: rate(x) for v, x in sorted(vr.items())}

    # engine trains
    tev = collections.defaultdict(list)
    for e in ev:
        if e['type'].startswith('task.train.unity.') and e['meta'].get('train') and e['meta'].get('train') != 'queue':
            tev[e['meta']['train']].append(e)
    trains = []
    for e in by['task.train.unity.start']:
        if e['meta'].get('dryRun'):
            continue
        tid = e['meta'].get('train')
        es = tev.get(tid, [])
        types = {x['type'] for x in es}
        done = [x for x in es if x['type'] == 'task.train.unity.done']
        canc = [x for x in es if x['type'] == 'task.train.unity.cancelled']
        err = [x for x in es if x['type'] == 'task.train.unity.error']
        landed = sorted({t for x in es if x['type'] == 'task.train.unity.landed' for t in (x['meta'].get('lanes') or [])})
        ends = [x['_t'] for x in done + canc + err]
        end = max(ends) if ends else None
        drops = [x for x in es if x['type'] == 'task.train.unity.dropped']
        trains.append({'id': tid, 'start': e['_t'], 'end': end, 'lanes': len(e['meta'].get('lanes') or []), 'landed': len(landed),
                       'hours': hours(e['_t'], end) if end else None, 'version': version_at(e['_t']),
                       'cause': None if landed else cause_of_train(types, drops, bool(canc), bool(err)),
                       'cancelled': bool(canc)})
    nol = [t for t in trains if not t['landed']]
    lost = collections.Counter()
    lost_n = collections.Counter()
    for t in nol:
        lost_n[t['cause']] += 1
        lost[t['cause']] += t['hours'] or 0
    out['E_engine_trains'] = {
        'started': len(trains), 'landed_something': sum(1 for t in trains if t['landed']),
        'landed_nothing': len(nol), 'no_end_event': sum(1 for t in trains if t['end'] is None),
        'hours_all': round(sum(t['hours'] or 0 for t in trains), 1),
        'hours_landed_nothing': round(sum(t['hours'] or 0 for t in nol), 1),
        'lost_hours_by_cause': [[c, round(h, 1), lost_n[c]] for c, h in lost.most_common()],
        'hours_of_trains_that_landed': stats([t['hours'] for t in trains if t['landed'] and t['hours'] is not None]),
        'lanes_per_landing_train': stats([t['landed'] for t in trains if t['landed']]),
        'by_version': {v: {'started': sum(1 for t in trains if t['version'] == v),
                           'landed_something': sum(1 for t in trains if t['version'] == v and t['landed']),
                           'hours_landed_nothing': round(sum(t['hours'] or 0 for t in trains if t['version'] == v and not t['landed']), 1)}
                       for v in sorted({t['version'] for t in trains})},
        'cancelled': sum(1 for t in trains if t['cancelled'])}
    # web trains
    wt = collections.defaultdict(list)
    for e in ev:
        if e['type'].startswith('task.train.') and not e['type'].startswith('task.train.unity.') and e['meta'].get('train'):
            wt[e['meta']['train']].append(e)
    wstart = [e for e in by['task.train.start'] if not e['meta'].get('dryRun')]
    wl = sum(1 for tid, es in wt.items() if any(x['type'] == 'task.train.landed' for x in es))
    out['E_web_trains'] = {'started': len(wstart), 'trains_that_landed': wl, 'died': len(by['task.train.died']),
                           'red_main': len(by['task.train.red_main']), 'dropped_lanes': len(by['task.train.dropped'])}

    # D. wrongly handed back (lower bound)
    def head_before(task, track, t):
        q = [x for x in queued[(task, track)] if x[0] <= t]
        return q[-1][1] if q else None
    res = {}
    for typ, track in (('task.train.dropped', 'web'), ('task.train.unity.dropped', 'engine')):
        c = collections.Counter()
        kinds = collections.Counter()
        for e in by[typ]:
            task = e.get('task')
            kind = drop_kind(e['msg'])
            kinds[kind] += 1
            if not task:
                c['no task id'] += 1
                continue
            blamed = kind in BLAME or (track == 'web' and kind == 'other')
            if not blamed:
                c['not a blame (conflict, empty lane)'] += 1
                continue
            h0 = head_before(task, track, e['_t'])
            nxt = [l for l in landings if l[0] == task and l[2] == track and l[1] > e['_t']]
            if not nxt:
                c['blamed, has not landed since'] += 1
                continue
            h1 = land_head.get((task, track, nxt[0][1]))
            if h0 and h1 and h0 == h1:
                c['blamed, then landed UNCHANGED (wrongly handed back)'] += 1
            elif h0 and h1:
                c['blamed, then landed with a changed head'] += 1
            else:
                c['blamed, head not recorded'] += 1
        res[track] = {'dropped': len(by[typ]), 'by_kind': dict(kinds), 'outcome': dict(c)}
    out['D_handed_back'] = res

    # F. step-ins
    step = collections.Counter()
    step_day = collections.defaultdict(collections.Counter)
    kinds = collections.Counter()
    def add(e, kind):
        a = actor_class(e)
        step[a] += 1
        step_day[day(e)][a] += 1
        kinds[(kind, a)] += 1
    for e in by['decision']:
        add(e, 'decision: ' + str(e['meta'].get('action')))
    for typ in ('task.train.unity.cancelled', 'task.train.cancelled'):
        for e in by[typ]:
            add(e, 'train cancelled')
    for typ in ('task.train.hold', 'beta.use', 'delegation.used'):
        for e in by[typ]:
            add(e, typ)
    for typ in by:
        if typ.startswith('approval.'):
            for e in by[typ]:
                add(e, 'approval')
    msg_ids = set()
    for e in ev:
        blob = (e.get('msg') or '') + ' ' + json.dumps(e['meta'])
        for m in re.findall(r'(?:msg|discord)\s+(\d{15,})', blob, re.I):
            msg_ids.add(m)
    out['F_step_ins'] = {
        'total': sum(step.values()), 'by_actor': dict(step),
        'per_day': {a: stats([step_day[d].get(a, 0) for d in all_days]) for a in step},
        'top_kinds': [[k[0], k[1], n] for k, n in kinds.most_common(18)],
        'distinct_owner_message_ids_quoted': len(msg_ids),
        'pages_and_alerts': {'line.blocker_paged': len(by['line.blocker_paged']), 'watch.alert': len(by['watch.alert']),
                             'comm.posted': len(by['comm.posted'])}}

    # G. cost
    ends = by['agent.session.end']
    cost = sum(float(e['meta'].get('costUsd') or 0) for e in ends)
    by_role = collections.Counter()
    by_tool = collections.Counter()
    for e in ends:
        by_role[e['meta'].get('role') or 'unknown'] += float(e['meta'].get('costUsd') or 0)
        by_tool[e['meta'].get('tool') or 'unknown'] += float(e['meta'].get('costUsd') or 0)
    unfinished = sum(float(e['meta'].get('costUsd') or 0) for e in ends if not str(e['meta'].get('reason') or '').startswith(('finished', 'refreshed')))
    nofinish_done = sum(float(e['meta'].get('costUsd') or 0) for e in ends if str(e['meta'].get('reason') or '') == 'finished without task done')
    uniq = len({l[0] for l in landings})
    out['G_cost'] = {
        'sessions': len(ends), 'sessions_with_cost': sum(1 for e in ends if 'costUsd' in e['meta']),
        'cost_usd_total': round(cost, 2), 'cost_per_day': round(cost / len(all_days), 2),
        'cost_per_landed_task': round(cost / uniq, 2) if uniq else None,
        'cost_per_landing': round(cost / len(landings), 2) if landings else None,
        'by_role': {k: round(v, 2) for k, v in by_role.most_common()},
        'by_tool': {k: round(v, 2) for k, v in by_tool.most_common()},
        'cost_of_sessions_that_did_not_finish': round(unfinished, 2),
        'cost_of_sessions_finished_without_task_done': round(nofinish_done, 2),
        'tokens_in': sum(int(e.get('tokensIn') or 0) for e in ends), 'tokens_out': sum(int(e.get('tokensOut') or 0) for e in ends),
        'cache_read': sum(int(e['meta'].get('cacheRead') or 0) for e in ends),
        'end_reasons': dict(collections.Counter(re.sub(r'[:(].*', '', str(e['meta'].get('reason') or '')).strip() for e in ends).most_common(8))}

    # H. the game
    ms = {}
    try:
        doc = json.load(open(os.path.join(folder, 'milestones.json'), encoding='utf-8'))
        for name, m in doc.items():
            if isinstance(m, dict):
                ms[name] = {'criteria_marked_met': len(m.get('met') or {}), 'marked_by': sorted({str(v.get('by')) for v in (m.get('met') or {}).values() if isinstance(v, dict)})}
    except Exception as err:
        ms = {'error': str(err)}
    out['H_game'] = {
        'milestones': ms, 'playtest_builds_made': len(by['engine.playtest']),
        'distinct_playtest_folders': len({e['meta'].get('folder') for e in by['engine.playtest']}),
        'events_recording_a_person_playing': 0 if not any(t for t in by if 'played' in t or t == 'playtest.result') else sum(len(by[t]) for t in by if 'played' in t or t == 'playtest.result'),
        'visual_pass': len(by['visual.pass']), 'visual_fail': len(by['visual.fail']),
        'qa_bug': len(by['qa.bug']), 'tour_runs_done': len(by['engine.afterland.done']), 'tour_runs_failed': len(by['engine.afterland.failed']),
        'owner_visual_decisions_in_person': sum(1 for e in by['decision'] if e['meta'].get('action') == 'visual' and e['meta'].get('as') == 'person')}

    # I. value stream
    first = {}
    for typ in ('task.added', 'task.start'):
        for e in by[typ]:
            if e.get('task'):
                first.setdefault((typ, e['task']), e['_t'])
    vs = collections.defaultdict(list)
    done_once = set()
    for task, t, track, train in landings:
        if (task, track) in done_once:
            continue
        done_once.add((task, track))
        a, s = first.get(('task.added', task)), first.get(('task.start', task))
        q = queued[(task, track)]
        q0 = q[0][0] if q else None
        if a and s and s >= a:
            vs[(track, '1 added to first start (waits for an agent)')].append(hours(a, s))
        if s and q0 and q0 >= s:
            vs[(track, '2 first start to first hand-in (the work)')].append(hours(s, q0))
        if q0 and t >= q0:
            vs[(track, '3 first hand-in to landed (queue, checks, re-work)')].append(hours(q0, t))
        if a and t >= a:
            vs[(track, '4 added to landed (whole)')].append(hours(a, t))
    out['I_value_stream_hours'] = {f'{k[0]}: {k[1]}': stats(v) for k, v in sorted(vs.items())}
    out['I_requeues_per_landed_engine_task'] = stats([len(queued[(task, 'engine')]) for (task, track) in done_once if track == 'engine'])

    # J. per version summary
    pv = {}
    span = collections.Counter(version_at(datetime.fromisoformat(d + 'T12:00:00+07:00')) for d in all_days)
    for v in span:
        n = sum(1 for l in landings if version_at(l[1]) == v)
        pv[v] = {'days': span[v], 'landings': n, 'landings_per_day': round(n / span[v], 1)}
    out['J_by_version'] = pv

    text = json.dumps(out, indent=1)
    if len(sys.argv) > 2:
        open(sys.argv[2], 'w').write(text)
    print(text)


if __name__ == '__main__':
    main()
