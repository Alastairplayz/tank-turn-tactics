class TargetGui {
    constructor(actionState, color, upperCountLimit, getRange = player => player.range) {
        this.hoverOnSelectedTarget = false;
        this.confirming = false;

        this.count = 1;

        this.actionState = actionState;
        this.getRange = getRange
        this.color = color

        this.upperCountLimit = upperCountLimit;

        if (userTank)
            this.init();
    }

    get targets() {
        if (!userTank) return [];
        const range = this.getRange(USER_PLAYER);
        return tankDriver.components.filter(tank =>
            tank !== userTank && inRange(userTank.box.coords, tank.box.coords, range)
        );
    }

    init() {
        this.selectedTarget = null;
        this.count = 1;
    }

    confirm() {
        console.log("Sending " + this.actionState)
        reFetching = true;
        sessionRequest(`/action/${ game._id }/${ this.actionState }/${ this.selectedTarget.player._id }/actions/${ this.count }`, { method: 'POST' })
            .then(() => {
                console.log("Success")
            })
            .catch(e => {
                console.log(e)
            })
            .finally(() => {
                refetch()
                this.cancel()

            })
    }

    cancel() {
        this.confirming = false;
        Driver.overrideMouse = false;

        this.init();
        updateInfo()

        actionState = ACTION_STATES.BUTTONS
        justCancelledActionsGui = true;
    }

    update(driver) {
        if (actionState !== this.actionState) return;
        if (this.selectedTarget && !this.targets.includes(this.selectedTarget) && !this.confirming) {
            this.init();
            this.hoverOnSelectedTarget = false;
        }
        Driver.overrideMouse = this.hoverOnSelectedTarget;

        if (this.selectedTarget && this.hoverOnSelectedTarget) {
            if (driver.mouse_events.scrollUp && this.count < USER_PLAYER.actions && this.upperCountLimit(this.count)) {
                this.count++;
            } else if (driver.mouse_events.scrollDown && this.count > 1) {
                this.count--;
            }
        }
    }

    markTargets(ctx, box, color) {
    }

    redraw(driver) {
        if (actionState !== this.actionState) return;
        const ctx = driver.canvas_ctx;

        this.targets.forEach(t => {
            if (this.selectedTarget && t === this.selectedTarget) {
                this.markTargets(ctx, t.box, this.color)
                ctx.fillStyle = this.color
                ctx.textBaseline = 'top'
                ctx.textAlign = 'center'

                ctx.font = '15px Hollow'
                ctx.fillText(this.count, center(t.box).x, t.box.y - GRID_SIZE * 3 / 4)
            } else {
                this.markTargets(ctx, t.box)
            }
        })
    }
}
