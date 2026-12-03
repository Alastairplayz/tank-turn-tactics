(async () => {
    const status = document.querySelector('#admin-status');
    try {
        const response = await fetch('/game/all');
        if (!response.ok) throw new Error('Could not load games.');
        const games = await response.json();
        const rows = games.map(game => {
            let control = 'Legacy game';
            if (game.participating) {
                control = 'Participant account';
            } else if (game.observing) {
                control = document.createElement('a');
                control.href = '/admin/games/' + game._id;
                control.textContent = 'Observer dashboard';
            } else if (game.ruleset === 'bop-002') {
                control = document.createElement('button');
                control.textContent = 'Enter as observer';
                control.onclick = async () => {
                    if (!window.confirm('Enter as an observer? You will be unable to join this game as a participant.')) return;
                    try {
                        const result = await sessionRequest('/admin/games/' + game._id + '/observe', { method: 'POST' });
                        if (!result.ok) throw new Error(await result.text());
                        window.location.assign('/admin/games/' + game._id);
                    } catch (error) {
                        status.textContent = error.message;
                    }
                };
            } else {
                control = document.createElement('button');
                control.textContent = 'Delete legacy game';
                control.onclick = async () => {
                    if (!window.confirm('Permanently delete this legacy game?')) return;
                    try {
                        const result = await sessionRequest('/game/' + game._id, {
                            method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true })
                        });
                        if (!result.ok) throw new Error(await result.text());
                        window.location.reload();
                    } catch (error) {
                        status.textContent = error.message;
                    }
                };
            }
            return [game.name, game.ruleset, game.status || (game.hasStarted ? 'Started' : 'Lobby'), control];
        });
        createTable(document.querySelector('#gamesTable'), ['Game', 'Ruleset', 'State', 'Observer'], rows);
    } catch (error) {
        status.textContent = error.message;
    }
})();
