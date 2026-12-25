import firebase_admin
from firebase_admin import credentials, firestore

sa = r'C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json'
cred = credentials.Certificate(sa)
app = firebase_admin.initialize_app(cred)
db = firestore.client()

coll = db.collection('device_registrations').stream()
print("Device Registrations:")
for d in coll:
    data = d.to_dict()
    print(f"ID: {d.id}")
    print(f"  Keys: {list(data.keys())[:20]}")  # Show first 20 keys
    # Print relevant fields
    for k in ['deviceId', 'deviceKeyHash', 'projectId', 'status', 'type']:
        if k in data:
            print(f"  {k}: {data[k]}")
    print()