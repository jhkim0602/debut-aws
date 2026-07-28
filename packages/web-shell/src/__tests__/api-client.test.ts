import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiClient, ApiError } from "@/lib/api-client";

// Mock next-auth/react
vi.mock("next-auth/react", () => ({
  getSession: vi.fn(() => Promise.resolve({ accessToken: "test-token-123" })),
}));

describe("ApiClient", () => {
  let client: ApiClient;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let fetchSpy: any;

  beforeEach(() => {
    client = new ApiClient("http://localhost:3001");
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("sends GET requests with auth header", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ id: "1", name: "Test" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );

    const result = await client.get<{ id: string; name: string }>("/users/1");

    expect(result).toEqual({ id: "1", name: "Test" });
    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:3001/users/1",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({
          Authorization: "Bearer test-token-123",
          "Content-Type": "application/json",
        }),
      })
    );
  });

  it("sends POST requests with body", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ id: "2" }), { status: 201 })
    );

    await client.post("/items", { name: "New Item" });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:3001/items",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "New Item" }),
      })
    );
  });

  it("sends PATCH requests", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ updated: true }), { status: 200 })
    );

    await client.patch("/items/1", { name: "Updated" });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:3001/items/1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ name: "Updated" }),
      })
    );
  });

  it("sends DELETE requests", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));

    await client.delete("/items/1");

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:3001/items/1",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("includes X-Correlation-ID header", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({}), { status: 200 })
    );

    await client.get("/test");

    const callArgs = fetchSpy.mock.calls[0][1] as RequestInit;
    const headers = callArgs.headers as Record<string, string>;
    expect(headers["X-Correlation-ID"]).toBeDefined();
    expect(headers["X-Correlation-ID"].length).toBeGreaterThan(5);
  });

  it("throws ApiError on non-OK response", async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ message: "Not found" }), { status: 404 })
    );

    try {
      await client.get("/missing");
      expect.fail("Expected ApiError to be thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(404);
      expect((err as ApiError).message).toBe("Not found");
    }
  });

  it("throws ApiError with generic message when body is not JSON", async () => {
    fetchSpy.mockResolvedValue(
      new Response("Internal Server Error", { status: 500 })
    );

    await expect(client.get("/broken")).rejects.toThrow(ApiError);
  });

  it("handles 204 No Content responses", async () => {
    fetchSpy.mockResolvedValue(new Response(null, { status: 204 }));

    const result = await client.delete("/items/1");
    expect(result).toBeUndefined();
  });
});
