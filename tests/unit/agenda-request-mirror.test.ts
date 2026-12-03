import { beforeEach, describe, expect, it, vi } from "vitest";

const scheduleReminder = vi.fn(async () => {});
const createMeeting = vi.fn(async () => ({ externalId: "ext", joinUrl: "https://example.test" }));
const publish = vi.fn();
vi.mock("@/server/agenda/reminders", () => ({ scheduleReminder, cancelBookingReminder: vi.fn() }));
vi.mock("@/server/agenda/settings", () => ({ getSettings: async () => ({
  slotMinutes: 30, timezone: "UTC", connector: "zoom", meetingLink: null,
}) }));
vi.mock("@/server/agenda/connectors", () => ({
  bindConnector: vi.fn(async () => ({ createMeeting })), markConnectorAuthError: vi.fn(),
}));
vi.mock("@/server/events/bus", () => ({ publish }));
vi.mock("@/server/leads/stage-history", () => ({ moveLeadToStage: vi.fn() }));

const existing: Record<string, unknown>[] = [];
const inserts: Record<string, unknown>[] = [];
const reminders: Record<string, unknown>[] = [];
const tables = {
  conversation: {}, contact: {}, booking: {}, bookingReminder: {},
};
let conversationRows: unknown[] = [];
let contactRows: unknown[] = [];
const at = new Date("2026-08-05T15:00:00.000Z");
const db = {
  select: () => {
    const query: Record<string, unknown> = {};
    query.from = (table: unknown) => {
      query.rows = table === tables.conversation ? conversationRows
        : table === tables.contact ? contactRows
          : table === tables.booking ? existing
            : table === tables.bookingReminder ? reminders : [];
      return query;
    };
    query.where = () => query;
    query.limit = async () => query.rows;
    return query;
  },
  insert: () => ({ values: (value: Record<string, unknown>) => {
    inserts.push(value);
    existing.push({ ...value, scheduledAt: at, status: "agendada", durationMinutes: 30,
      meetingLink: null, linkPending: false });
    const result = [existing.at(-1)];
    return { returning: () => Promise.resolve(result) };
  } }),
};
vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db")>();
  return { ...original, schema: { ...original.schema, ...tables }, getDb: () => db };
});

describe("espejo de peticiones aceptadas por Agenda", () => {
  beforeEach(() => {
    existing.length = 0; inserts.length = 0; reminders.length = 0;
    conversationRows = [{ contactId: "ct_1" }];
    contactRows = [{ id: "ct_1", name: "Ana" }];
    scheduleReminder.mockClear(); createMeeting.mockClear(); publish.mockClear();
    scheduleReminder.mockImplementation(async () => {});
  });

  it("crea un solo ancla por organización/request y programa D-1 sin efectos de agenda", async () => {
    const { mirrorAgendaRequestBooking } = await import("@/server/agenda/service");
    const input = { organizationId: "org_1", conversationId: "cv_1",
      agendaRequestId: "req_1", startUtc: at.toISOString() };
    const first = await mirrorAgendaRequestBooking(input);
    const second = await mirrorAgendaRequestBooking(input);
    expect(first.booking.agendaRequestId).toBe("req_1");
    expect(second.booking.id).toBe(first.booking.id);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ organizationId: "org_1", agendaRequestId: "req_1", connector: null });
    expect(scheduleReminder).toHaveBeenCalledTimes(2);
    expect(scheduleReminder).toHaveBeenCalledWith({ organizationId: "org_1", bookingId: first.booking.id, scheduledAt: at });
    expect(createMeeting).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("reintenta y repara D-1 cuando falló después de guardar la reserva", async () => {
    const { mirrorAgendaRequestBooking } = await import("@/server/agenda/service");
    const input = { organizationId: "org_1", conversationId: "cv_1",
      agendaRequestId: "req_1", startUtc: at.toISOString() };
    scheduleReminder.mockRejectedValueOnce(new Error("fallo temporal de base de datos"));

    await expect(mirrorAgendaRequestBooking(input)).rejects.toThrow("fallo temporal de base de datos");
    expect(existing).toHaveLength(1);
    expect(inserts).toHaveLength(1);

    const replay = await mirrorAgendaRequestBooking(input);
    expect(replay.booking.id).toBe(existing[0]?.id);
    expect(inserts).toHaveLength(1);
    expect(scheduleReminder).toHaveBeenCalledTimes(2);
    expect(scheduleReminder).toHaveBeenLastCalledWith({
      organizationId: "org_1", bookingId: existing[0]?.id, scheduledAt: at,
    });
  });

  it.each(["sent", "cancelled"] as const)(
    "no reinicia una reminder D-1 existente en estado %s al reproducir la reserva",
    async (status) => {
      const { mirrorAgendaRequestBooking } = await import("@/server/agenda/service");
      const input = { organizationId: "org_1", conversationId: "cv_1",
        agendaRequestId: "req_1", startUtc: at.toISOString() };
      await mirrorAgendaRequestBooking(input);
      reminders.push({ id: "rem_1", status, attempts: 2, confirmations: [{ dueAt: "historic" }] });
      scheduleReminder.mockClear();
      existing[0] = {
        id: "bk_1", organizationId: "org_1", conversationId: "cv_1",
        scheduledAt: at, agendaRequestId: "req_1", status: "agendada",
        durationMinutes: 30, meetingLink: null, linkPending: false,
      };

      await mirrorAgendaRequestBooking(input);

      expect(reminders[0]).toMatchObject({
        id: "rem_1", status, attempts: 2, confirmations: [{ dueAt: "historic" }],
      });
      expect(scheduleReminder).not.toHaveBeenCalled();
    }
  );

  it.each([
    { conversationId: "cv_other", startUtc: at.toISOString() },
    { conversationId: "cv_1", startUtc: "2026-08-05T15:30:00.000Z" },
  ])("rechaza replay con conversación u hora distintas ($conversationId, $startUtc)", async (mismatch) => {
    const { mirrorAgendaRequestBooking } = await import("@/server/agenda/service");
    const { bookingErrorResponse } = await import("@/server/agenda/http");
    const input = { organizationId: "org_1", conversationId: "cv_1",
      agendaRequestId: "req_1", startUtc: at.toISOString() };
    await mirrorAgendaRequestBooking(input);

    let caught: unknown;
    try {
      await mirrorAgendaRequestBooking({ ...input, ...mismatch });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ name: "BookingError", code: "conflict" });
    const response = bookingErrorResponse(caught);
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "conflict" } });
    expect(inserts).toHaveLength(1);
  });

  it("no acepta conversación ni contacto fuera del tenant", async () => {
    const { mirrorAgendaRequestBooking, BookingError } = await import("@/server/agenda/service");
    conversationRows = [];
    await expect(mirrorAgendaRequestBooking({ organizationId: "org_1", conversationId: "cv_other", agendaRequestId: "req_1", startUtc: at.toISOString() }))
      .rejects.toBeInstanceOf(BookingError);
    conversationRows = [{ contactId: "ct_other" }]; contactRows = [];
    await expect(mirrorAgendaRequestBooking({ organizationId: "org_1", conversationId: "cv_1", agendaRequestId: "req_2", startUtc: at.toISOString() }))
      .rejects.toBeInstanceOf(BookingError);
    expect(inserts).toHaveLength(0);
  });

});
