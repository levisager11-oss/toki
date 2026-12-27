import { describe, expect, it } from "vitest";
import { barShift, isTextField } from "../src/lib/bottomBar";

// An iPhone in the home-screen app: the page is 785 high on a screen of 844.
const at = (natural: number, full = 785, screenH = 844) => barShift({ full, natural, screenH });
const field = (tagName: string, type = "", isContentEditable = false) => isTextField({ tagName, type, isContentEditable });

describe("the bottom bar on phones", () => {
  it("is moved back down when iOS keeps the screen as short as with the keyboard open", () => {
    expect(at(485)).toBe(300);
    // A keyboard on a phone held sideways is lower.
    expect(at(190, 390, 390)).toBe(200);
  });
  it("stays where it is when it is right", () => {
    expect(at(785)).toBe(0);
  });
  it("stays where it is while the address bar folds and after the keyboard, when iOS is off by a little", () => {
    for (const off of [1, 9, 24, 59, 81, 114]) expect(at(785 - off)).toBe(0);
  });
  it("never goes below the screen, whatever height iOS reports", () => {
    expect(at(485, 2000)).toBe(844 - 485);
    expect(at(870)).toBe(844 - 870);
  });
  it("works without a known screen height", () => {
    expect(at(485, 785, 0)).toBe(300);
    expect(at(785, 785, 0)).toBe(0);
  });
});

describe("what counts as typing", () => {
  it("is a field that opens the keyboard", () => {
    for (const type of ["text", "search", "email", "password", "url", "tel", "number"]) expect(field("INPUT", type)).toBe(true);
    expect(field("TEXTAREA", "textarea")).toBe(true);
    expect(field("DIV", "", true)).toBe(true);
  });
  it("is not a filter, a switch, a dropdown or a button", () => {
    for (const type of ["radio", "checkbox", "range", "file", "color", "submit", "button"]) expect(field("INPUT", type)).toBe(false);
    expect(field("SELECT", "select-one")).toBe(false);
    expect(field("BUTTON", "submit")).toBe(false);
    expect(field("IFRAME")).toBe(false);
    expect(isTextField(null)).toBe(false);
  });
});
