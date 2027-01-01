import { describe, expect, it } from "vitest";
import { booksListReturn } from "@/lib/admin-return";

describe("booksListReturn", () => {
  it("keeps the list page, tab and search", () => {
    expect(booksListReturn("/host-console/books?page=16")).toBe("/host-console/books?page=16");
    expect(booksListReturn("/host-console/books?tab=hidden&q=%D8%B1%D9%88%D8%A7%D9%8A%D8%A9&page=2")).toBe(
      "/host-console/books?tab=hidden&q=%D8%B1%D9%88%D8%A7%D9%8A%D8%A9&page=2"
    );
  });

  it("drops unknown or useless parameters", () => {
    expect(booksListReturn("/host-console/books?page=1&tab=active&x=1")).toBe("/host-console/books");
    expect(booksListReturn("/host-console/books?page=abc")).toBe("/host-console/books");
  });

  it("never leaves the books list", () => {
    for (const bad of [
      "https://evil.example/host-console/books",
      "//evil.example/host-console/books",
      "/host-console/customers",
      "/host-console/books/../customers",
      "javascript:alert(1)",
      "",
      null,
      undefined,
      42,
    ]) {
      expect(booksListReturn(bad)).toBe("/host-console/books");
    }
  });
});
