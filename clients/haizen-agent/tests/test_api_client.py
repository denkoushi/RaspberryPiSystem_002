from http.client import IncompleteRead
from io import BytesIO
from unittest.mock import patch
from urllib.error import HTTPError

from haizen_agent.api_client import post_haizen_scan


def test_incomplete_error_body_keeps_http_status_and_closes_response():
    stream = BytesIO()
    error = HTTPError("https://server", 503, "Unavailable", {}, stream)
    with patch.object(stream, "read", side_effect=IncompleteRead(b"partial")), patch(
        "urllib.request.urlopen", side_effect=error
    ) as request:
        result = post_haizen_scan(
            api_base_url="https://server", x_client_key="fixture", tls_skip_verify=False,
            manufacturing_order_barcode_raw="order", distribution_number=None, raw_barcode=None,
        )
    request.assert_called_once()
    assert stream.closed
    assert result.status == 503
    assert result.body is None
