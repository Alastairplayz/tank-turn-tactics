function commandInbox(getGame, self, controller, locate) {
    const menu = document.getElementById('game-notifications');
    const list = document.getElementById('notification-list');
    const total = document.getElementById('unread-count');
    const markAll = document.getElementById('notifications-read-all');
    const status = document.getElementById('notifications-status');
    let busy = false;

    function message(entry) {
        const name = getGame().players.find(player => player._id === entry.other)?.name || 'Another participant';
        switch (entry.action) {
            case 'attack': return name + ' attacked · ' + entry.damage + ' HP lost'
                + (entry.absorbed ? ' · Your fort absorbed ' + entry.absorbed : '') + (entry.defeated ? ' · Eliminated' : '');
            case 'transfer': return name + ' sent ' + Object.entries(entry.amounts).filter(([, value]) => value)
                .map(([field, value]) => value + ' ' + field.toUpperCase()).join(', ');
            case 'captureFactory': case 'loseFactory': return (entry.action === 'captureFactory' ? 'Captured ' : 'Lost ')
                + factoryName(entry.resource) + ' at ' + coordinateLabel(entry);
            case 'collectDrop': return 'Supply drop collected · ' + Object.entries(entry.amounts)
                .map(([field,value]) => value + ' ' + field.toUpperCase()).join(', ');
            case 'rounds': return 'Rounds credited: ' + (entry.from === entry.to ? entry.to : entry.from + '–' + entry.to)
                + (entry.council?.length ? ' · Council and event outcomes available' : '')
                + (entry.amounts ? ' · Factory income: ' + entry.amounts.wood + ' wood, ' + entry.amounts.metal + ' metal' : '');
            case 'pause': return 'Administrator paused the game';
            case 'resume': return 'Administrator resumed the game';
            case 'terminate': return 'Game terminated · ' + entry.reason;
            default: return 'Game settings changed';
        }
    }

    async function mark(id, all) {
        if (busy) return;
        busy = true;
        draw();
        const game = getGame();
        try {
            const response = await sessionRequest('/game/' + game._id + '/notifications', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, all })
            });
            if (!response.ok) throw new Error(await response.text());
            const latest = await response.json();
            const byId = new Map(latest.map(entry => [entry.id, entry]));
            const current = getGame();
            current.notifications = (current.notifications || []).map(entry => byId.get(entry.id) || entry);
            status.textContent = 'Marked read.';
        } catch (error) { status.textContent = error.message; }
        finally { busy = false; draw(); }
    }

    function draw() {
        const game = getGame();
        const notices = (controller ? game.actorNotifications?.[self()._id] : game.notifications) || [];
        const unread = notices.filter(entry => entry.unread).length;
        total.textContent = unread ? '(' + unread + ' unread)' : '';
        markAll.hidden = controller;
        markAll.disabled = !unread || busy;
        markAll.onclick = () => mark(notices[0].id, true);
        const rows = notices.map(entry => {
            const row = document.createElement('li');
            const text = document.createElement('span');
            text.textContent = (entry.epoch ? 'Test ' + entry.epoch + ' · ' : '') + 'R' + entry.round + ' · '
                + new Date(entry.timestamp).toLocaleString() + ' · ' + message(entry);
            row.append(text);
            if (locate && ['captureFactory', 'loseFactory'].includes(entry.action)) {
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = 'Locate ' + coordinateLabel(entry);
                button.onclick = () => locate({ x: entry.x, y: entry.y });
                row.append(button);
            }
            if (entry.unread) {
                row.className = 'unread-notice';
                if (!controller) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.textContent = 'Mark read';
                    button.disabled = busy;
                    button.onclick = () => mark(entry.id, false);
                    row.append(button);
                }
            }
            return row;
        });
        if (!rows.length) {
            const empty = document.createElement('li');
            empty.textContent = 'No notifications.';
            rows.push(empty);
        }
        list.replaceChildren(...rows);
    }

    if (location.hash === '#game-notifications') menu.open = true;
    return { draw };
}
