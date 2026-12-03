
class Tank extends Driver.ActiveComponent {
    constructor(player) {
        super();
        this.player = player

        this.move(player.position)
    }


    move(pos) {
        this.box = grid[pos.x][pos.y];

        this.x = this.box.x;
        this.y = this.box.y;
        this.width = this.box.width;
        this.height = this.box.height;
    }

    update(driver) {
        // On tank selected
        if (driver.mouse_events.pressed
            && inBounds(driver.mouse_events, this)
            && (actionState === ACTION_STATES.SELECT || actionState === ACTION_STATES.BUTTONS)
            && !gameOver) {

            if (actionState === ACTION_STATES.BUTTONS && actionPopups.some(a => a.hover)) return;

            // Enable/disable upgrades
            if (selectedTank === userTank) {
                enableUpgrades()

                // Toggle
                if (actionState === ACTION_STATES.BUTTONS) {
                    actionState = ACTION_STATES.SELECT
                } else {
                    actionState = ACTION_STATES.BUTTONS
                }

            } else {
                disableUpgrades()
            }

            // Set true if just switched to player
            if (selectedTank !== userTank && this === userTank) {
                actionState = ACTION_STATES.BUTTONS
            }

            if (USER_PLAYER.actions <= 0 || reFetching) actionState = ACTION_STATES.SELECT

            selectedTank = this;

            updateInfo()

            driver.mouse_events.down = false
        }


        if (driver.key_pressed['Escape'] && this === userTank) {
            if (justCancelledActionsGui) {
                justCancelledActionsGui = false
            } else if (actionState === ACTION_STATES.BUTTONS) {
                actionState = ACTION_STATES.SELECT
            }
        }


        if (USER_PLAYER.actions <= 0) {
            actionState = ACTION_STATES.SELECT
        }
    }

    /**
     * @param {CanvasRenderingContext2D} ctx
     * @param {string} color
     */
    drawTriangle(ctx, color) {
        const padding = this.width / 6;
        const center = { x: this.x + this.width / 2, y: this.y + padding };
        const left = { x: this.x + padding, y: this.y + this.height - padding - 6 }
        const right = { x: this.x + this.width - padding, y: left.y }


        ctx.beginPath();
        ctx.moveTo(center.x, center.y);
        ctx.lineTo(right.x, right.y)
        ctx.lineTo(left.x, left.y)
        ctx.lineTo(center.x, center.y)
        ctx.closePath();
        ctx.strokeStyle = color
        ctx.lineWidth = 2
        ctx.setLineDash([])
        ctx.fillStyle = '#202c2e';
        ctx.fill();
        ctx.stroke();
    }

    redraw(driver) {
        const ctx = driver.canvas_ctx;
        const selected = selectedTank === this;
        const color = this.player.color === '#00ffc3' ? '#90b9ac' : this.player.color || '#c9b49b';

        ctx.save();
        if (selected) {
            ctx.fillStyle = 'rgba(235, 215, 167, 0.14)';
            ctx.fillRect(this.x + 2, this.y + 2, this.width - 4, this.height - 4);
            ctx.strokeStyle = '#f2d9a1';
            ctx.lineWidth = 2;
            ctx.strokeRect(this.x + 3, this.y + 3, this.width - 6, this.height - 6);
        }

        this.drawTriangle(ctx, color);
        ctx.fillStyle = selected ? '#fff3d6' : '#d0d9d6';
        ctx.font = 'bold 12px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText(this.player.health ?? '', this.x + this.width / 2, this.y + this.height / 2 + 6);
        ctx.fillText(shortenName(this.player.name, 6), this.x + this.width / 2, this.y + this.height - 3, this.width - 10);
        ctx.restore();
    }
}
