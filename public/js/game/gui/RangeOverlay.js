function drawRangeOverlay(ctx) {
    if (gameOver || !selectedTank) return;

    const tiles = new Set();
    const add = tile => tiles.add(tile);
    let mode = ACTION_STATES.ATK;

    if (actionState === ACTION_STATES.MV && userTank) {
        mode = ACTION_STATES.MV;
        const remaining = USER_PLAYER.actions - (moveGui.boxes.length - 1);
        const origin = moveGui.getCurrentBox();
        const occupied = new Set(tankDriver.components.filter(tank => tank !== userTank).map(tank => tank.box));
        visitRangeTiles(grid, origin.coords, remaining, inMoveRange, tile => {
            if (tile !== origin && tile !== userTank.box && !occupied.has(tile)) add(tile);
        });
    } else if (actionState === ACTION_STATES.GV && userTank) {
        mode = ACTION_STATES.GV;
        const range = transferRange(USER_PLAYER.range, game.giveRangeOffset);
        visitRangeTiles(grid, userTank.box.coords, range, inRange, tile => {
            if (tile !== userTank.box) add(tile);
        });
    } else {
        const choosingTarget = actionState === ACTION_STATES.ATK && userTank;
        const sources = choosingTarget ? [userTank]
            : rangeDisplay === RANGE_DISPLAY.ALL ? tankDriver.components : [selectedTank];
        for (const tank of sources) {
            visitRangeTiles(grid, tank.box.coords, tank.player.range, inRange, tile => {
                if (tile !== tank.box) add(tile);
            });
        }
    }

    ctx.save();
    if (mode === ACTION_STATES.GV) {
        ctx.strokeStyle = c_giveRange;
        ctx.setLineDash([3, 3]);
    } else {
        ctx.fillStyle = mode === ACTION_STATES.MV ? c_moveTile : c_attackTile;
    }

    for (const tile of tiles) {
        const { x, y, width, height } = tile;
        if (mode === ACTION_STATES.GV) ctx.strokeRect(x + 3.5, y + 3.5, width - 7, height - 7);
        else ctx.fillRect(x + 1, y + 1, width - 2, height - 2);
    }
    ctx.restore();
}
