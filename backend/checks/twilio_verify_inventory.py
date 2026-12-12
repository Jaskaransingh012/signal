import json
import os
import httpx

def check():
    response = httpx.get("https://verify.twilio.com/v2/Services", auth=(os.environ["TWILIO_ACCOUNT_SID"], os.environ["TWILIO_AUTH_TOKEN"]), params={"PageSize": 20}, timeout=10)
    data = response.json()
    result = {"http_status": response.status_code}
    if response.is_success:
        result["verify_services_found"] = len(data.get("services", []))
    elif type(data.get("code")) is int:
        result["error_code"] = data["code"]
    return result

try:
    print("TWILIO_VERIFY_INVENTORY " + json.dumps(check()), flush=True)
except (httpx.HTTPError, KeyError, ValueError) as exc:
    print("TWILIO_VERIFY_INVENTORY " + json.dumps({"exception": type(exc).__name__}), flush=True)
