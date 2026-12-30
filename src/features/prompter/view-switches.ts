import type { PreferenceName } from "../../application/preferences/preferences.ts";
import type { PrompterFeaturePorts } from "./ports.ts";

export function setToggle(btn: HTMLElement | null, on: boolean): void {
  if (!btn) return;
  btn.classList.toggle("is-active", on);
  btn.setAttribute("aria-pressed", on ? "true" : "false");
}

export function createViewSwitches(ports: Pick<PrompterFeaturePorts, "preferences">, turned: (scroller: HTMLElement) => void) {
  let mirror: boolean;
  let flip: boolean;
  let underlines: boolean;

  function read(): void {
    mirror = ports.preferences.prompterFlag("prompterMirror");
    flip = ports.preferences.prompterFlag("prompterFlip");
    underlines = ports.preferences.prompterFlag("prompterUnderlines");
  }

  function applyOrientation(): void {
    const scroller = document.getElementById("prompter-scroll") as HTMLElement;
    scroller.classList.toggle("mirror", mirror);
    scroller.classList.toggle("flip", flip);
    const prompter = document.getElementById("prompter") as HTMLElement;
    prompter.classList.toggle("pp-mirrored", mirror);
    prompter.classList.toggle("pp-flipped", flip);
    setToggle(document.getElementById("pp-mirror"), mirror);
    setToggle(document.getElementById("pp-flip"), flip);
    turned(scroller);
  }

  function applyUnderlines(): void {
    (document.getElementById("prompter") as HTMLElement).classList.toggle("pp-no-underlines", !underlines);
    setToggle(document.getElementById("pp-underlines"), underlines);
  }

  return {
    read,
    apply(): void {
      applyOrientation();
      applyUnderlines();
    },
    heard(name: PreferenceName): void {
      if (name === "prompterMirror" || name === "prompterFlip") {
        if (ports.preferences.prompterFlag("prompterMirror") === mirror && ports.preferences.prompterFlag("prompterFlip") === flip) return;
        mirror = ports.preferences.prompterFlag("prompterMirror");
        flip = ports.preferences.prompterFlag("prompterFlip");
        applyOrientation();
      } else if (name === "prompterUnderlines") {
        underlines = ports.preferences.prompterFlag(name);
        applyUnderlines();
      }
    },
    mirror: (): boolean => mirror,
    flip: (): boolean => flip,
    underlines: (): boolean => underlines,
    setMirror(on: boolean): void {
      mirror = on;
      ports.preferences.setPrompterFlag("prompterMirror", on);
      applyOrientation();
    },
    setFlip(on: boolean): void {
      flip = on;
      ports.preferences.setPrompterFlag("prompterFlip", on);
      applyOrientation();
    },
    setUnderlines(on: boolean): void {
      underlines = on;
      ports.preferences.setPrompterFlag("prompterUnderlines", on);
      applyUnderlines();
    }
  };
}
