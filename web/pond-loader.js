// pond-loader: load the koi pond only when its slot comes near the viewport.
// This file is small and has no imports, so a page can load it early.

/**
 * Wait until `element` is within 300 px of the viewport, then import the pond
 * module from `src` and mount it. Returns a promise of the pond controller.
 */
export function lazyPond(
  element,
  options = {},
  src = new URL("./koi-pond.js", import.meta.url),
) {
  return new Promise((resolve, reject) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        import(src.toString())
          .then((module) => module.mountPond(element, options))
          .then(resolve, reject);
      },
      { rootMargin: "300px" },
    );
    observer.observe(element);
  });
}
