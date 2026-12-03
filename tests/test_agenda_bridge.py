from __future__ import annotations

import httpx
import pytest

from app.agenda_bridge import AgendaBridge


@pytest.mark.asyncio
async def test_agenda_bridge_envia_peticio(respx_mock):
    ruta = respx_mock.post("https://proves.example/api/whatsapp/requests").mock(
        return_value=httpx.Response(201, json={"ok": True, "duplicate": False})
    )
    resultat = await AgendaBridge("https://proves.example", "t" * 32).create_request(
        {"sourceEventId": "booking-1", "clientName": "Prova"}
    )
    assert resultat == {"ok": True, "duplicate": False}
    assert ruta.calls[0].request.headers["Authorization"] == "Bearer " + "t" * 32


@pytest.mark.asyncio
async def test_agenda_bridge_error_http_no_trenca_la_reserva(respx_mock):
    respx_mock.post("https://proves.example/api/whatsapp/requests").mock(
        return_value=httpx.Response(503)
    )
    assert await AgendaBridge("https://proves.example", "t" * 32).create_request({}) is None


@pytest.mark.asyncio
async def test_agenda_bridge_repeticio_conserva_la_clau_idempotent(respx_mock):
    ruta = respx_mock.post("https://proves.example/api/whatsapp/requests").mock(
        return_value=httpx.Response(200, json={"ok": True, "duplicate": True})
    )
    payload = {"sourceEventId": "booking-1"}
    await AgendaBridge("https://proves.example", "t" * 32).create_request(payload)
    resultat = await AgendaBridge("https://proves.example", "t" * 32).create_request(payload)
    assert resultat == {"ok": True, "duplicate": True}
    assert [r.request.content for r in ruta.calls] == [b'{"sourceEventId":"booking-1"}'] * 2


@pytest.mark.asyncio
async def test_agenda_bridge_accepta_peticio_original_amb_source_event_id(respx_mock):
    ruta = respx_mock.post(
        "https://proves.example/api/whatsapp/requests/req_1/accepted"
    ).mock(return_value=httpx.Response(200, json={
        "requestId": "req_1", "jobId": "job_1", "startUtc": "2026-07-20T16:00:00Z",
        "endUtc": "2026-07-20T16:30:00Z",
    }))
    resultat = await AgendaBridge("https://proves.example", "t" * 32).accept_request(
        "req_1", "vocero:conv_1:2026-07-20T16:00:00Z", "2026-07-20T16:00:00Z"
    )
    assert resultat == {
        "requestId": "req_1", "jobId": "job_1", "startUtc": "2026-07-20T16:00:00Z",
        "endUtc": "2026-07-20T16:30:00Z",
    }
    assert ruta.calls[0].request.content == (
        b'{"sourceEventId":"vocero:conv_1:2026-07-20T16:00:00Z","startUtc":"2026-07-20T16:00:00Z"}'
    )
