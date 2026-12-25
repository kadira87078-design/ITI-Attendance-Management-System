import urllib.request

url = 'https://iti-attendance-backend.onrender.com/'
headers = {}
req = urllib.request.Request(url, method='GET', headers=headers)
try:
    with urllib.request.urlopen(req, timeout=10) as r:
        print(f"Status: {r.status}")
        print(f"Response: {r.read().decode()[:300]}")
except urllib.error.HTTPError as e:
    print(f"HTTP Error: {e.code}")
    print(f"Response: {e.read().decode()[:300]}")
except Exception as e:
    print(f"Error: {e}")