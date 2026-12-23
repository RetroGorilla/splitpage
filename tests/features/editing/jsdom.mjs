import { JSDOM } from "jsdom";

export function jsdomWindow(html = "<!doctype html><body></body>") {
  return new JSDOM(html).window;
}
