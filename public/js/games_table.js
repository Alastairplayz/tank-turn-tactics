const _MS_PER_DAY = 1000 * 60 * 60 * 24;

// a and b are javascript Date objects
function dateDiffInDays(a, b) {
    try {
        // Discard the time and time-zone information.
        const utc1 = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
        const utc2 = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());

        return Math.abs(Math.floor((utc2 - utc1) / _MS_PER_DAY));

    } catch (e) {
        return "?"
    }
}

function formatDate(d) {
    try {
        return `${ d.getFullYear() }-${ d.getMonth() + 1 }-${ d.getDate() }`;
    } catch (e) {
        return d
    }
}

function generateGamesTable(tableQuery, gameObjects) {
    // Generate games table
    const games = gameObjects
    let table = document.querySelector(tableQuery);

    if (table.length) table = table[0];

    const tableHeaders = [ 'Game', 'Players', 'State' ]

    const tableRows = games.map(game => {
        const gameLink = document.createElement("a");
        gameLink.href = "/play?game=" + game._id
        gameLink.textContent = game.name;

        let message = 'Day ' + dateDiffInDays(new Date(), new Date(game.startedAt));

        if (game.status === 'paused') {
            message = 'Paused';
        } else if (!game.hasStarted) {
            message = 'Lobby'
        } else if (game.players.filter(p => p.alive).length <= 1) {
            message = 'Finished'
        }

        return [
            gameLink,
            game.players.length,
            message
        ];
    });

    createTable(table, tableHeaders, tableRows)

}

function createTable(container, headers, rows) {
    const table = document.createElement("table")

    const tableRow = document.createElement("tr")

    for (let i = 0; i < headers.length; i++) {
        const tableHeader = document.createElement("th")
        tableHeader.innerHTML = headers[i]
        tableRow.appendChild(tableHeader)
    }

    table.appendChild(tableRow)

    for (let i = 0; i < rows.length; i++) {

        const tableRow = document.createElement("tr")

        for (let j = 0; j < headers.length; j++) {
            const tableElement = document.createElement("td");
            if (rows[i][j] instanceof HTMLElement) {
                tableElement.appendChild(rows[i][j])
            } else {
                tableElement.textContent = rows[i][j]
            }

            tableRow.appendChild(tableElement)
        }

        table.appendChild(tableRow)
    }

    container.appendChild(table)
}