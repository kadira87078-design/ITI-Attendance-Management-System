import urllib.request
import json

url = 'https://iti-attendance-backend.onrender.com/call/syncAttendance'
payload = json.dumps({"data": {}}).encode('utf-8')
headers = {
    'Content-Type': 'application/json',
    'X-Sync-Device-Id': 'essl-pc-demo',
    'X-Sync-Key': '8ba3bc5c5ec3e7b4b6bdd8772d24fb64f4eb4bc1986f9dffa8e1e56e8294d902'
}

req = urllib.request.Request(url, data=payload, method='POST', headers=headers)
try:
    with urllib.request.urlopen(req, timeout=10) as r:
        print(f"Status: {r.status}")
        print(f"Response: {r.read().decode()[:500]}")
except urllib.error.HTTPError as e:
    print(f"HTTP Error: {e.code}")
    print(f"Response: {e.read().decode()[:500]}")
except Exception as e:
    print(f"Error: {e}")