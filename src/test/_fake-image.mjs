const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const context = () => ({
  drawImage() {}, clearRect() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fillText() {}, strokeText() {}
});

export function fakeImageDecoder(t, dataUrl = png, size = 1) {
  const ImageBefore = globalThis.Image;
  globalThis.Image = class {
    width = size;
    height = size;
    set src(value) { if (value) queueMicrotask(() => this.onload()); }
  };
  t.after(() => { globalThis.Image = ImageBefore; });
  t.mock.method(window.HTMLCanvasElement.prototype, "getContext", context);
  t.mock.method(window.HTMLCanvasElement.prototype, "toDataURL", () => dataUrl);
}
