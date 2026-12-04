const homeGameList = (() => {
    const modes = { standard: 'Standard', custom: 'Custom', sandbox: 'Sandbox', legacy: 'Legacy' };
    const statuses = { active: 'Active', paused: 'Paused', lobby: 'Lobby', finished: 'Finished', terminated: 'Terminated' };
    const priority = { active: 0, paused: 1, lobby: 2, sandbox: 3, finished: 4 };

    function status(game) {
        if (game.status === 'terminated') return 'terminated';
        if (!game.hasStarted) return 'lobby';
        if (game.status === 'paused' || game.status === 'finished') return game.status;
        if (game.ruleset === 'legacy' && game.players.filter(player => player.alive).length <= 1) return 'finished';
        return 'active';
    }

    function group(game) {
        if (game.mode === 'sandbox') return 'sandbox';
        const state = status(game);
        return state === 'paused' ? 'active' : state === 'terminated' ? 'finished' : state;
    }

    function startTime(game) {
        return game.startedAt ? Date.parse(game.startedAt) || 0 : 0;
    }

    function byNewest(a, b) {
        return startTime(b) - startTime(a) || String(a._id).localeCompare(String(b._id));
    }

    function list(games, filter, search) {
        const query = search.trim().toLocaleLowerCase();
        const rank = game => priority[game.mode === 'sandbox' ? 'sandbox' : status(game) === 'terminated' ? 'finished' : status(game)];
        return games.filter(game => (filter === 'archived' ? game.archived
            : !game.archived && (filter === 'all' || group(game) === filter))
            && game.name.toLocaleLowerCase().includes(query))
            .sort((a, b) => rank(a) - rank(b) || byNewest(a, b));
    }

    function featured(games) {
        return games.filter(game => !game.archived && game.mode !== 'sandbox' && !game.observing && status(game) === 'active').sort(byNewest)[0];
    }

    function action(game) {
        const id = encodeURIComponent(game._id);
        if (game.observing && !game.controller) return { label: 'Observe', href: '/admin/games/' + id };
        const labels = { active: 'Resume', lobby: 'Enter lobby', finished: 'Review', sandbox: 'Open sandbox' };
        return { label: labels[group(game)], href: '/play?game=' + id };
    }

    function meta(game) {
        return [
            modes[game.mode] || 'Standard',
            Number.isInteger(game.round) && game.hasStarted ? 'Round ' + game.round : null,
            game.players.length + (game.players.length === 1 ? ' participant' : ' participants'),
            game.clockMode === 'manual' ? 'Manual clock' : null
        ].filter(Boolean);
    }

    return { status, statuses, group, list, featured, action, meta };
})();

if (typeof module !== 'undefined') module.exports = homeGameList;
else (() => {
    const e = id => document.getElementById(id);
    const { status, statuses, group, list, featured, action, meta } = homeGameList;
    const section = e('home-feature');
    const welcome = [...section.children];
    const search = e('games-search');
    const searchPanel = e('games-search-panel');
    const searchToggle = e('games-search-toggle');
    const filters = [...e('games-filters').querySelectorAll('[data-filter]')];
    const feedback = e('games-feedback');
    const fallback = e('games-copy-fallback');
    const inviteInput = e('games-invite-link');
    let games = JSON.parse(e('my-games-data').textContent);
    let filter = 'all';
    let managing = false;
    let refreshing = false;

    function node(tag, text, className) {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function icon(name) {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const use = document.createElementNS(svg.namespaceURI, 'use');
        svg.setAttribute('aria-hidden', 'true');
        use.setAttribute('href', '#home-icon-' + name);
        svg.append(use);
        return svg;
    }

    function link(game, primary) {
        const destination = action(game);
        const label = primary && destination.label === 'Resume' ? 'Resume game' : destination.label;
        const element = node('a', label, primary ? 'home-primary' : 'home-action');
        element.href = destination.href;
        if (primary) {
            const arrow = node('span', '→');
            arrow.setAttribute('aria-hidden', 'true');
            element.append(arrow);
        } else {
            element.setAttribute('aria-label', label + ' ' + game.name);
        }
        return element;
    }

    function metadata(game, primary = false) {
        const state = status(game);
        const details = meta(game).map(value => node('span', value));
        const nextRound = game.nextRoundAt && game.clockMode !== 'manual' ? new Date(game.nextRoundAt) : null;
        if (!primary && nextRound && !Number.isNaN(nextRound.getTime())) {
            const time = node('time', 'Next round ' + nextRound.toLocaleString());
            time.dateTime = nextRound.toISOString();
            details.push(time);
        }
        const badge = node('span', statuses[state], 'home-status ' + state);
        const line = node('p', undefined, 'home-meta');
        line.append(...(primary ? [...details, badge] : [badge, ...details]));
        return line;
    }

    function drawFeature() {
        const game = featured(games);
        section.classList.toggle('home-welcome', !game);
        if (!game) {
            section.replaceChildren(...welcome);
            return;
        }
        const heading = node('h1', game.name);
        heading.id = 'home-feature-title';
        const actions = node('div', undefined, 'home-actions');
        actions.append(link(game, true));
        section.replaceChildren(node('p', 'Continue game', 'home-kicker'), heading, metadata(game, true), actions);
    }

    async function copy(game) {
        const url = new URL('/join', location.origin);
        url.searchParams.set('game', game.inviteCode);
        try {
            await navigator.clipboard.writeText(url.href);
            fallback.hidden = true;
            feedback.textContent = 'Invitation copied for ' + game.name + '.';
        } catch (error) {
            inviteInput.value = url.href;
            fallback.hidden = false;
            feedback.textContent = 'Automatic copying is unavailable.';
            inviteInput.select();
        }
    }

    async function manage(game, remove, status) {
        if (managing || refreshing) return;
        if (remove && !window.confirm('Permanently delete “' + game.name
            + '”? Its plans, game history and invitation will be deleted.')) return;
        managing = true;
        e('games-refresh').disabled = true;
        status.textContent = 'Saving…';
        const url = '/game/' + encodeURIComponent(game._id);
        try {
            const response = await sessionRequest(url + (remove ? '' : '/archive'), {
                method: remove ? 'DELETE' : 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(remove ? { confirm: true, revision: game.revision } : { archived: !game.archived })
            });
            if (!response.ok) {
                status.textContent = response.status === 409 ? 'The game changed. Use Refresh, then confirm again.' : await response.text();
                return;
            }
            if (remove) games = games.filter(entry => entry._id !== game._id);
            else game.archived = !game.archived;
            drawFeature();
            drawList();
            filters.find(button => button.dataset.filter === filter)?.focus();
            feedback.textContent = game.name + (remove ? ' deleted.' : game.archived ? ' hidden.' : ' restored.');
        } catch (error) {
            status.textContent = 'Could not confirm the change. Refresh the list before trying again.';
        } finally {
            managing = false;
            e('games-refresh').disabled = false;
        }
    }

    function management(game) {
        const menu = node('details', undefined, 'home-manage');
        const label = node('summary', 'Manage', 'home-action');
        label.setAttribute('aria-label', 'Manage ' + game.name);
        const panel = node('div', undefined, 'home-manage-actions');
        const status = node('p', '', 'home-manage-feedback');
        status.setAttribute('role', 'status');
        const archive = node('button', game.archived ? 'Restore' : 'Hide from My games', 'home-action');
        archive.type = 'button';
        archive.onclick = () => manage(game, false, status);
        panel.append(archive);
        if (game.deleteKind) {
            const remove = node('button', 'Delete ' + game.deleteKind, 'home-action home-danger');
            remove.type = 'button';
            remove.onclick = () => manage(game, true, status);
            panel.append(remove);
        }
        panel.append(status);
        menu.append(label, panel);
        return menu;
    }

    function row(game) {
        const item = node('article', undefined, 'home-row');
        const map = node('div', undefined, 'home-map-icon');
        map.append(icon('map'));
        const info = node('div');
        info.append(node('h3', game.name, 'home-game-name'), metadata(game));
        const actions = node('div', undefined, 'home-row-actions');
        actions.append(link(game, false));
        if (game.inviteCode) {
            const button = node('button', undefined, 'home-icon-button');
            button.type = 'button';
            button.title = 'Copy invitation link';
            button.setAttribute('aria-label', 'Copy invitation link for ' + game.name);
            button.append(icon('copy'));
            button.addEventListener('click', () => copy(game));
            actions.append(button);
        }
        if (game.unread !== undefined && game.hasStarted) {
            const activity = node('a', '🔔 ' + game.unread, 'home-action home-notifications');
            activity.href = action(game).href + '#game-notifications';
            activity.setAttribute('aria-label', game.unread + ' unread activity notices for ' + game.name);
            actions.append(activity);
        }
        actions.append(management(game));
        item.append(map, info, actions);
        return item;
    }

    function drawList() {
        const counts = { all: 0, active: 0, lobby: 0, sandbox: 0, finished: 0, archived: 0 };
        for (const game of games) {
            if (game.archived) counts.archived++;
            else {
                counts.all++;
                counts[group(game)]++;
            }
        }
        for (const button of filters) {
            const key = button.dataset.filter;
            button.setAttribute('aria-pressed', String(key === filter));
            button.querySelector('.home-count').textContent = counts[key];
        }
        const rows = list(games, filter, search.value).map(row);
        if (!rows.length) {
            const message = filter === 'archived' && !counts.archived ? 'No archived games.'
                : filter === 'all' && !counts.all && !search.value.trim() ? 'Games you join or create will appear here.'
                    : 'No matching games.';
            rows.push(node('p', message, 'home-empty'));
        }
        e('my-games').replaceChildren(...rows);
    }

    function clearSearch() {
        search.value = '';
        drawList();
    }

    filters.forEach(button => button.addEventListener('click', () => {
        filter = button.dataset.filter;
        drawList();
    }));
    search.addEventListener('input', drawList);
    searchToggle.addEventListener('click', () => {
        searchPanel.hidden = !searchPanel.hidden;
        searchToggle.setAttribute('aria-expanded', String(!searchPanel.hidden));
        if (searchPanel.hidden) clearSearch();
        else search.focus();
    });
    e('games-search-clear').addEventListener('click', () => {
        clearSearch();
        search.focus();
    });
    e('games-refresh').addEventListener('click', async event => {
        if (managing || refreshing) return;
        const button = event.currentTarget;
        refreshing = true;
        button.disabled = true;
        feedback.textContent = 'Refreshing games…';
        try {
            const response = await fetch('/game/user');
            if (!response.ok) throw new Error('Could not refresh games. Try again.');
            games = await response.json();
            drawFeature();
            drawList();
            feedback.textContent = 'Game list updated.';
        } catch (error) {
            feedback.textContent = 'Could not refresh games. Try again.';
        } finally {
            refreshing = false;
            button.disabled = false;
        }
    });

    drawFeature();
    drawList();
})();
