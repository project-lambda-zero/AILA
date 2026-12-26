class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

globalThis.ResizeObserver = ResizeObserverStub;

globalThis.matchMedia = (media: string): MediaQueryList => ({
  media,
  matches: false,
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => false,
});

Object.defineProperties(HTMLElement.prototype, {
  clientWidth: { configurable: true, value: 1024 },
  offsetWidth: { configurable: true, value: 1024 },
});

Object.defineProperty(HTMLElement.prototype, "inert", {
  configurable: true,
  get(this: HTMLElement): boolean {
    return this.hasAttribute("inert");
  },
  set(this: HTMLElement, value: boolean) {
    this.toggleAttribute("inert", value);
  },
});

Object.defineProperties(Element.prototype, {
  getAnimations: { configurable: true, value: () => [] },
  scrollIntoView: { configurable: true, value: () => undefined },
});
