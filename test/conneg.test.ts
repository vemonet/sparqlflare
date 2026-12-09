import { describe, expect, it } from "vitest";
import { acceptsHtml, negotiate } from "../src/worker/conneg";

const OFFERED = ["text/html", "text/turtle", "application/rdf+xml"] as const;

describe("negotiate", () => {
  it("gives the first offered type without a header, for */*, or when nothing matches", () => {
    expect(negotiate(null, OFFERED)).toBe("text/html");
    expect(negotiate("*/*", OFFERED)).toBe("text/html");
    expect(negotiate("image/png", OFFERED)).toBe("text/html");
  });

  it("follows q values, the most specific range deciding", () => {
    expect(negotiate("text/turtle", OFFERED)).toBe("text/turtle");
    expect(negotiate("text/turtle, */*;q=0.1", OFFERED)).toBe("text/turtle");
    expect(negotiate("text/html;q=0.5, application/rdf+xml", OFFERED)).toBe("application/rdf+xml");
    // What the OWL API sends.
    expect(
      negotiate("application/rdf+xml, application/xml; q=0.7, text/xml; q=0.6, text/plain; q=0.1, */*; q=0.09", OFFERED),
    ).toBe("application/rdf+xml");
    // What browsers send.
    expect(negotiate("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", OFFERED)).toBe("text/html");
    expect(negotiate("text/html;q=0, */*", OFFERED)).toBe("text/turtle");
  });
});

describe("acceptsHtml", () => {
  it("is true only when HTML is named", () => {
    expect(acceptsHtml("text/html,application/xhtml+xml,*/*;q=0.8")).toBe(true);
    expect(acceptsHtml("*/*")).toBe(false);
    expect(acceptsHtml(null)).toBe(false);
    expect(acceptsHtml("text/html;q=0, */*")).toBe(false);
  });
});
