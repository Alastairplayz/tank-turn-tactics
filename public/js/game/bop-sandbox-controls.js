function sandboxControls({ getGame, getActor, getTile, isBusy, request, choose, changed, describeBill }) {
    const e = id => document.getElementById(id);
    const fields = ['hp', 'ap', 'wood', 'metal', 'range'];
    const number = id => e(id).valueAsNumber;
    const actorMenu = e('sandbox-actor');
    const schedule = sessionForm('sandbox-session');
    const console = e('sandbox-console');
    const bill = e('sandbox-test-bill');
    const recipient = e('sandbox-test-recipient');
    e('sandbox-console-open').onclick = () => console.showModal();
    for (const tab of console.querySelectorAll('[data-test-tab]')) tab.onclick = () => {
        for (const item of console.querySelectorAll('[data-test-tab]')) item.setAttribute('aria-pressed',String(item===tab));
        for (const pane of console.querySelectorAll('[data-test-pane]')) pane.hidden = pane.dataset.testPane!==tab.dataset.testTab;
    };
    function previewBill() {
        if (!bill) return;
        e('sandbox-test-parameters').hidden = bill.value !== 'appropriation';
        const preview = e('sandbox-test-bill-effect');
        preview.replaceChildren();
        describeBill(preview,bill.value,{target:recipient.value,material:e('sandbox-test-material').value});
    }
    if (bill) {
        bill.replaceChildren(...Object.entries(bopRules.councilBills).map(([id,item])=>new Option(item.name,id)));
        bill.onchange = recipient.onchange = e('sandbox-test-material').onchange = previewBill;
    }
    e('sandbox-clock').onchange = () => schedule.show(e('sandbox-clock').value === 'session');
    const controls = [...document.querySelectorAll('[data-sandbox-action]')];
    const grants = [...document.querySelectorAll('[data-sandbox-grant]')];
    const drafts = new Map();
    const input = field => e('sandbox-reserve-' + field);
    const draftFor = actor => {
        if (!drafts.has(actor._id)) drafts.set(actor._id, new Map());
        return drafts.get(actor._id);
    };
    const staleFields = (actor, draft) => [...draft].filter(([field, entry]) =>
        actor[field] !== entry.base || entry.stale).map(([field]) => field);

    function syncReserves(actor) {
        const draft = draftFor(actor);
        const stale = staleFields(actor, draft);
        for (const field of fields) {
            const value = draft.get(field)?.value ?? String(actor[field]);
            if (input(field).value !== value) input(field).value = value;
            input(field).disabled = isBusy();
            input(field).setAttribute('aria-invalid', String(stale.includes(field)));
        }
        e('sandbox-reserve-feedback').textContent = stale.length
            ? 'Current ' + stale.map(field => field.toUpperCase() + ' ' + actor[field]).join(', ')
                + ' changed since editing. Review your edits and reconcile before applying.' : '';
        e('sandbox-rebase').hidden = !stale.length;
        e('sandbox-discard').hidden = !draft.size;
        controls.find(button => button.dataset.sandboxAction === 'reserves').disabled =
            isBusy() || !actor.alive || !draft.size || Boolean(stale.length);
    }

    for (const field of fields) input(field).oninput = event => {
        const actor = getActor();
        const draft = draftFor(actor);
        if (event.target.value === String(actor[field])) draft.delete(field);
        else {
            const previous = draft.get(field);
            draft.set(field, { value: event.target.value, base: previous?.base ?? actor[field], stale: previous?.stale });
        }
        syncReserves(actor);
    };

    e('sandbox-rebase').onclick = () => {
        const actor = getActor();
        for (const [field, entry] of draftFor(actor)) {
            entry.base = actor[field];
            entry.stale = false;
        }
        syncReserves(actor);
    };
    e('sandbox-discard').onclick = () => {
        drafts.delete(getActor()._id);
        e('sandbox-eliminate').checked = false;
        syncReserves(getActor());
    };

    function sync(initialize = false) {
        const game = getGame();
        const actor = getActor();
        if (!actor) return;
        const signature = JSON.stringify(game.players.map(player => [player._id, player.name, player.alive]));
        if (actorMenu.dataset.players !== signature) {
            actorMenu.replaceChildren(...game.players.map(player => {
                const option = new Option(player.name + (player.alive ? '' : ' · eliminated'), player._id);
                option.disabled = !player.alive && !player.fictional;
                return option;
            }));
            actorMenu.dataset.players = signature;
            const owner = e('sandbox-factory-owner');
            const previous = owner.value;
            owner.replaceChildren(new Option('Neutral',''), ...game.players.filter(player => player.alive).map(player => new Option(player.name, player._id)));
            owner.value = previous;
            if (recipient) {
                const selected = recipient.value;
                recipient.replaceChildren(...game.players.filter(player=>player.alive).map(player=>new Option(player.name,player._id)));
                if ([...recipient.options].some(option=>option.value===selected)) recipient.value=selected;
            }
            if (e('sandbox-test-roster') && (!e('sandbox-test-roster').value || !console.open)) {
                e('sandbox-test-roster').value = game.players.filter(player=>!player.alive).length;
            }
        }
        actorMenu.value = actor._id;
        actorMenu.disabled = isBusy();
        if (actorMenu.dataset.actor !== actor._id) e('sandbox-eliminate').checked = false;
        actorMenu.dataset.actor = actor._id;
        e('sandbox-subject').textContent = actor.name + ' · ' + fields.map(field => field.toUpperCase() + ' ' + actor[field]).join(' · ');
        if (e('sandbox-test-role')) e('sandbox-test-role').textContent = (actor.alive ? 'Eliminate ' : 'Restore ') + actor.name;
        const effectKey = JSON.stringify([game.revision,bill?.value,recipient?.value]);
        if (bill && bill.dataset.effect !== effectKey) { bill.dataset.effect = effectKey; previewBill(); }
        const clockNote = game.clockMode==='manual' ? 'Advance all round effects on demand.'
            : game.clockMode==='daily' ? (game.daily.openedAt
                ? 'An early boundary moves the test AP ledger forward. Military availability still follows the configured schedule.'
                : 'Open the first session in Host timing. The sandbox starts at round zero with no starting AP.')
                : 'Switch to a manual clock below to advance a boundary on demand.';
        e('sandbox-test-clock-note').textContent = clockNote;
        e('sandbox-tile').textContent = 'Selected tile ' + coordinateLabel(getTile());
        if (initialize) {
            e('sandbox-clock').value = game.clockMode;
            schedule.fill(game.sessionSchedule);
            schedule.show(game.clockMode === 'session');
            e('sandbox-minutes').value = game.settings.roundInterval;
            for (const field of document.querySelectorAll('[data-rule]')) field.value = game.pending[field.dataset.rule] ?? game.settings[field.dataset.rule];
            if (e('setup-unit')) e('setup-unit').value = 'minutes';
            drawBopMap(e('setup-map'), { ...game, players: [] });
            e('setup-map-count').textContent = game.size.width + '×' + game.size.height + ' · Current sandbox map';
        }
        const logs = (game.interventions || []).slice(-25).reverse().map(event => {
            const row = document.createElement('p');
            const subject = game.players.find(player => player._id === (event.details.actorId || event.details.actingId));
            row.textContent = 'R' + event.round + ' · ' + event.actor + ' · ' + event.action
                + (subject ? ' · ' + subject.name : '') + (event.details.reason ? ' · ' + event.details.reason : '');
            return row;
        });
        e('sandbox-history').replaceChildren(...logs);
        const unavailable = {
            advance: game.clockMode !== 'manual' || game.status !== 'active',
            pause: game.clockMode !== 'timed' || game.status !== 'active',
            resume: game.status !== 'paused',
            openSession: game.clockMode !== 'session' || game.status !== 'active' || game.session?.open,
            grantAp: !actor.alive || !['active', 'paused'].includes(game.status)
        };
        for (const button of controls) {
            const action = button.dataset.sandboxAction;
            button.disabled = isBusy() || Boolean(unavailable[action]);
            if (action === 'testBoundary') button.disabled ||= game.status!=='active' || !['manual','daily'].includes(game.clockMode)
                || game.clockMode==='daily' && !game.daily?.openedAt || button.dataset.operation==='ballot' && !game.council?.session;
            if (['testPolitics','testRoster','quickTest'].includes(action)) button.disabled ||= game.status!=='active';
            if (action === 'clock') button.disabled ||= game.clockMode==='daily';
        }
        for (const button of grants) button.disabled = isBusy() || unavailable.grantAp;
        syncReserves(actor);
    }

    async function control(kind, grant, operation) {
        if (isBusy()) return;
        const game = getGame();
        const actor = getActor();
        const draft = draftFor(actor);
        const action = ['position','fort','bridge','factory'].includes(kind) ? 'correction' : kind;
        const payload = { action, kind, target: actor._id, tile: getTile(), revision: game.revision, confirm: true, reason: e('sandbox-reason').value };
        if (operation) payload.operation = operation;
        if (kind === 'testRoster' && operation === 'stage') payload.count = number('sandbox-test-roster');
        if (kind === 'testPolitics' && ['stage','stageVotes','apply'].includes(operation)) {
            payload.bill = bill.value;
            if (bill.value === 'appropriation') Object.assign(payload,{target:recipient.value,material:e('sandbox-test-material').value});
            if (operation === 'stageVotes') Object.assign(payload,{
                support:number('sandbox-test-support'),opposition:number('sandbox-test-opposition'),abstain:number('sandbox-test-abstain')
            });
        }
        if (kind === 'grantAp') payload.amount = grant ?? number('sandbox-grant-amount');
        if (kind === 'advance') payload.count = number('sandbox-round-count');
        if (kind === 'clock') Object.assign(payload, { clockMode: e('sandbox-clock').value, duration: { value: number('sandbox-minutes'), unit: 'minutes' },
            ...(e('sandbox-clock').value === 'session' ? { sessionSchedule: schedule.read() } : {}) });
        if (kind === 'openSession') payload.minutes = schedule.read().duration;
        if (kind === 'reserves') {
            if (!draft.size || staleFields(actor, draft).length) return;
            payload.values = Object.fromEntries([...draft].map(([field]) => [field, input(field).valueAsNumber]));
            payload.eliminate = e('sandbox-eliminate').checked;
        }
        if (action === 'correction') Object.assign(payload, { present: e('sandbox-present').checked, operational: e('sandbox-present').checked,
            owner: e('sandbox-factory-owner').value || null, stored: number('sandbox-factory-stock') });
        if (kind === 'settings') {
            payload.settings = {};
            for (const field of document.querySelectorAll('[data-rule]')) {
                const key = field.dataset.rule;
                const previous = game.pending[key] ?? game.settings[key];
                if (key === 'roundInterval') {
                    const unit = e('setup-unit').value;
                    const factor = { minutes: 1, hours: 60, days: 1440 }[unit];
                    if (field.valueAsNumber * factor !== previous) payload.duration = { value: field.valueAsNumber, unit };
                } else if (field.valueAsNumber !== previous) payload.settings[key] = field.valueAsNumber;
            }
        }
        const prompt = kind === 'reset' ? 'Reset to the opening? A new test epoch starts and saved plans stay separate.'
            : kind === 'clock' ? 'Apply clock mode? Timed mode starts a fresh deadline.' : 'Apply this sandbox test intervention?';
        if (!['grantAp','advance','quickTest','testBoundary'].includes(kind) && !confirm(prompt)) return;
        const result = await request(payload, kind);
        if (kind !== 'reserves') return;
        if (result === 'ok') {
            drafts.delete(actor._id);
            e('sandbox-eliminate').checked = false;
        } else if (result === 'conflict') {
            for (const entry of draft.values()) entry.stale = true;
        }
        syncReserves(getActor());
    }

    actorMenu.onchange = event => { choose(event.target.value); changed(); };
    for (const button of controls) button.onclick = () => control(button.dataset.sandboxAction,undefined,button.dataset.operation);
    for (const button of grants) button.onclick = () => control('grantAp', Number(button.dataset.sandboxGrant));
    return sync;
}
