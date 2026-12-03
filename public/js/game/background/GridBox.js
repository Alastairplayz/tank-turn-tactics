
class GridBox extends Driver.PassiveComponent {
    constructor(coords, x, y, width, height, fillColor) {
        super();
        this.fillColor = fillColor;

        this.coords = coords;
        this.x = x;
        this.y = y;
        this.width = width;
        this.height = height;
    }

    onMouseEvent = (driver, e) => {
        if (gameOver) {
            hoveredBox = { x: -100, y: -100, coords: { x: -1, y: -1 } }
        }

        let mouseX = e.offsetX;
        let mouseY = e.offsetY

        if (inBounds({ x: mouseX, y: mouseY }, this)) {
            hoveredBox = this;
        }
    }

    redraw = driver => {
        const ctx = driver.canvas_ctx;
        ctx.lineWidth = 1;
        ctx.fillStyle = this.fillColor;
        ctx.fillRect(this.x, this.y, this.width, this.height);
        ctx.strokeStyle = '#667977';
        ctx.strokeRect(this.x + 0.5, this.y + 0.5, this.width, this.height);
    }
}
