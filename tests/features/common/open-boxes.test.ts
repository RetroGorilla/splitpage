import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addFormBoxes, createPausedNotes, followHidden, holdBox, onScreen, openBoxGroup, returnBox, sameName, sameSpot, sameWords, showStored, showStoredAgain, startTyping,
  touched, whenStored
} from "../../../src/features/common/open-boxes.ts";
import { jsdomWindow } from "../editing/jsdom.mjs";

const doc = (jsdomWindow() as unknown as Window).document;

function box(stored: string, typed = stored, at = typed.length): HTMLTextAreaElement {
  const made = doc.createElement("textarea");
  made.defaultValue = stored;
  doc.body.replaceChildren(made);
  made.focus();
  made.value = typed;
  made.setSelectionRange(at, at);
  return made;
}
const state = (made: HTMLInputElement | HTMLTextAreaElement) => [made.value, made.defaultValue, made.selectionStart];

test("open boxes: outer spaces and Windows line ends are not typing, and a name also runs its spaces together", () => {
  assert.equal(sameWords("a\r\nb ", " a\nb"), true);
  assert.equal(sameWords("a  b", "a b"), false);
  assert.equal(sameName(" a \n b ", "a b"), true);
  assert.equal(touched(box("Blue", "Blue ")), false);
  assert.equal(touched(box("Blue", "Blue!")), true);
});

test("open boxes: a place in the text stays between the same two letters", () => {
  assert.equal(sameSpot("Blue", "New Blue", 2), 6);
  assert.equal(sameSpot("Blue", "Blue one", 2), 2);
  assert.equal(sameSpot("Blue", "Bl", 4), 2);
  assert.equal(sameSpot("one two three", "one 2 three", 13), 11);
  assert.equal(sameSpot("one two three", "one 2 three", 6), 5);
  assert.equal(sameSpot("", "Blue", 0), 0);
});

test("open boxes: a box nobody typed in takes the new text, and a typed one keeps its words over it", () => {
  const untouched = box("Blue", "Blue", 2);
  showStored(untouched, "New Blue");
  assert.deepEqual(state(untouched), ["New Blue", "New Blue", 6]);
  const typed = box("Blue", "Blue!", 5);
  showStored(typed, "New Blue");
  assert.deepEqual(state(typed), ["Blue!", "New Blue", 5]);
  const spaced = box("Blue", "Blue ", 5);
  showStored(spaced, "Blue");
  assert.deepEqual(state(spaced), ["Blue ", "Blue", 5], "a space just typed is not taken away");
  spaced.blur();
  showStored(spaced, "Blue");
  assert.equal(spaced.value, "Blue");
});

test("open boxes: a text area nobody typed in keeps its selection when it is shown the stored text", () => {
  const fresh = (stored: string): HTMLTextAreaElement => {
    const made = doc.createElement("textarea");
    let own = stored;
    // why: Chromium drops the selection at every write to defaultValue while nothing was typed, and jsdom does not
    Object.defineProperty(made, "defaultValue", {
      get: () => own, set: (text: string) => { own = text; made.textContent = text; made.setSelectionRange(0, 0); }
    });
    made.textContent = stored;
    doc.body.replaceChildren(made);
    made.focus();
    made.setSelectionRange(0, stored.length);
    return made;
  };
  const span = (made: HTMLTextAreaElement) => [made.value, made.selectionStart, made.selectionEnd];
  for (const [stored, text, after] of [
    ["Low tide", "Low tide", ["Low tide", 0, 8]],
    ["Low tide", "Low tide\n", ["Low tide\n", 0, 8]],
    ["Low tide", "At low tide", ["At low tide", 0, 11]]
  ] as const) {
    const made = fresh(stored);
    showStored(made, text);
    assert.deepEqual(span(made), after, JSON.stringify(text));
  }

  const followed = fresh("Low tide");
  showStored(followed, "Low tide\n");
  showStored(followed, "Low tide");
  assert.equal(followed.value, followed.defaultValue, "a line break added and taken away again leaves nothing to write");
});

test("open boxes: a box drawn again gets typed words back and stored ones only from the script", () => {
  const typed = holdBox(box("Blue", "Blxue", 3)), next = box("Theirs");
  returnBox(next, typed);
  assert.deepEqual(state(next), ["Blxue", "Theirs", 3]);
  const untouched = holdBox(box("Blue", "Blue", 2)), later = box("New Blue");
  returnBox(later, untouched);
  assert.deepEqual(state(later), ["New Blue", "New Blue", 6]);
  const saved = holdBox(box("Blue", "Bl ue", 3)), renamed = box("Bl ue");
  returnBox(renamed, saved, true);
  assert.deepEqual([...state(renamed), touched(renamed)], ["Bl ue", "Bl ue", 3, false]);
  const other = holdBox(box("Lens", "mug", 3)), merged = box("Mug");
  returnBox(merged, other, true);
  assert.deepEqual(state(merged), ["Mug", "Mug", 3], "a name the script keeps differently is shown as the script has it");
  returnBox(null, other);
});

test("open boxes: letters taken back uncover the newer stored text, once, and only while it is not the writer's own", () => {
  const retype = (made: HTMLTextAreaElement, text: string): HTMLTextAreaElement => {
    made.value = text;
    made.setSelectionRange(2, 2);
    showStoredAgain(made);
    return made;
  };
  const typed = box("Blue", "Blue!", 5);
  showStored(typed, "New Blue");
  showStored(typed, "Our New Blue");
  assert.deepEqual(state(retype(typed, "Blu")), ["Blu", "Our New Blue", 2], "still the writer's own words");
  assert.deepEqual(state(retype(typed, "Blue")), ["Our New Blue", "Our New Blue", 10]);
  assert.equal(retype(typed, "Blue").value, "Blue", "the old words typed again are meant");

  const redrawn = box("New Blue");
  returnBox(redrawn, { ...holdBox(box("Blue", "Blue!", 5)), focused: false });
  assert.deepEqual(state(retype(redrawn, "Blue")).slice(0, 2), ["New Blue", "New Blue"]);

  const stored = box("Blue", "Blue!", 5);
  showStored(stored, "New Blue");
  stored.defaultValue = stored.value;
  assert.equal(retype(stored, "Blue").value, "Blue", "once the box is stored, going back is a change of its own");
  assert.equal(retype(box("Blue", "Blue!"), "Blue").value, "Blue");
});

test("open boxes: an edit that starts from the stored text stands, whatever was typed before it", () => {
  const settled = box("Blue", "Blue!", 5);
  showStored(settled, "Blue now");
  startTyping(settled);
  settled.value = "Blue";
  showStoredAgain(settled);
  assert.equal(settled.value, "Blue now", "the letters were the writer's own until now");

  showStored(settled, "Blue now");
  settled.value = "Blue now!";
  showStored(settled, "Blue again");
  settled.value = settled.defaultValue;
  startTyping(settled);
  settled.value = "Blue now";
  showStoredAgain(settled);
  assert.equal(settled.value, "Blue now", "deleted from the stored text");
});

test("open boxes: a box is on screen while it is in the page and nothing around it is hidden", () => {
  const form = doc.createElement("form"), made = form.appendChild(doc.createElement("input"));
  assert.equal(onScreen(made), false);
  doc.body.replaceChildren(form);
  assert.equal(onScreen(made), true);
  form.hidden = true;
  assert.equal(onScreen(made), false);
  assert.equal(onScreen(null), false);
});

test("open boxes: a hidden copy of a box shows the words that are held, or the stored text, and a box in sight is left alone", () => {
  const seen = box("Blue", "Blue one"), panel = doc.createElement("div"), copy = doc.createElement("textarea");
  panel.hidden = true;
  copy.defaultValue = "Blue";
  copy.value = "Blue o";
  panel.append(copy);
  doc.body.append(panel);
  followHidden([seen, copy], "Blue two");
  assert.deepEqual([seen.value, copy.value], ["Blue one", "Blue two"]);
  assert.deepEqual([seen, copy].map(made => made.hasAttribute("data-unsaved")), [false, true]);
  followHidden([seen, copy], "");
  assert.equal(copy.value, "", "emptied words are held too");
  const untouched = doc.createElement("textarea");
  untouched.defaultValue = "Blue";
  panel.append(untouched);
  followHidden([untouched], "Blue two");
  assert.deepEqual([untouched.value, untouched.hasAttribute("data-unsaved")], ["Blue", false], "the next draw fills it");
  followHidden([seen, copy], null);
  assert.deepEqual([seen.value, copy.value, copy.hasAttribute("data-unsaved")], ["Blue one", "Blue", false]);
});
test("open boxes: a step waits for the script to show the write, and hears when it does not", async () => {
  const heard: boolean[] = [];
  whenStored(() => true, stored => { heard.push(stored); });
  assert.deepEqual(heard, [true]);
  let there = false;
  queueMicrotask(() => { there = true; });
  whenStored(() => there, stored => { heard.push(stored); });
  whenStored(() => false, stored => { heard.push(stored); });
  assert.deepEqual(heard, [true]);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(heard, [true, true, false]);
});

test("open boxes: Escape finds the words from before the first pause until something else is stored", () => {
  const paused = createPausedNotes();
  paused.wrote("b1", "Blue", "Blue o");
  paused.wrote("b1", "Blue o", "Blue one");
  assert.equal(paused.before("b1", "Blue one"), "Blue");
  assert.equal(paused.before("b2", "Blue one"), null);
  assert.equal(paused.before("b1", "Theirs"), null, "a co-writer's later words are not undone");
  paused.clear();
  assert.equal(paused.before("b1", "Blue one"), null);
});

test("open boxes: a group writes notes before a pause ends, names only when asked, and each refused box once", () => {
  const notes = [box("Blue", "Blue!"), box("Red", "Red!")], names = [box("Ann", "Anne")], refused = [box("Bo", "Bob"), box("Cy", "Cyd")];
  const log: string[] = [];
  const write = (made: HTMLTextAreaElement, paused: boolean): void => { log.push(made.value + (paused ? " paused" : "")); made.defaultValue = made.value; };
  const group = openBoxGroup<HTMLTextAreaElement>(
    { boxes: () => notes, name: made => made.value, notes: true, commit: write },
    { boxes: () => refused, name: made => made.value, commit: made => { log.push(made.value + " refused"); } },
    { boxes: () => names, name: made => made.value, commit: write }
  );
  assert.equal(group.open(), true);
  group.pause?.();
  assert.deepEqual(log.splice(0), ["Blue! paused", "Red! paused"]);
  group.commit();
  assert.deepEqual(log, ["Bob refused", "Cyd refused", "Anne"]);
  assert.equal(group.open(), true, "refused words still count");
  assert.deepEqual(group.names(), ["Bob", "Cyd"]);
});

test("open boxes: an add form counts by its name, and is emptied once its item is added", () => {
  const form = doc.createElement("form");
  form.innerHTML = '<input name="name"><input name="path">';
  doc.body.replaceChildren(form);
  const [name, path] = form.querySelectorAll("input") as unknown as [HTMLInputElement, HTMLInputElement];
  let allowed = false;
  const added: string[] = [];
  const group = addFormBoxes("the new item in Packing", () => form, () => { if (allowed) added.push(name.value); return allowed; });
  path.value = "a/b";
  assert.equal(group.open(), false);
  name.value = "Lamp";
  assert.equal(group.open(), true);
  group.commit();
  assert.deepEqual([name.value, path.value], ["Lamp", "a/b"]);
  allowed = true;
  form.remove();
  group.commit();
  assert.deepEqual([group.open(), added, name.value], [false, [], "Lamp"], "a form in a view that was left waits for its writer");
  doc.body.replaceChildren(form);
  group.commit();
  assert.deepEqual([added, name.value, path.value, group.open()], [["Lamp"], "", "", false]);
  assert.equal(addFormBoxes("the new item in Packing", () => null, () => true).open(), false);
});
