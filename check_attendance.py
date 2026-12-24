import firebase_admin
from firebase_admin import credentials, firestore

SERVICE_ACCOUNT_PATH = r"C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json"
cred = credentials.Certificate(SERVICE_ACCOUNT_PATH)
default_app = firebase_admin.initialize_app(cred)
db = firestore.client()

# Check all attendance records
print("=== All attendance records ===")
all_att = list(db.collection("attendance_records").stream())
for doc in all_att:
    data = doc.to_dict()
    sid = data.get('studentId', '')[:12]
    date = data.get('date', '')
    in_t = data.get('inTime')
    out_t = data.get('outTime')
    status = data.get('status', '')
    print(f"  studentId={sid}, date={date}, inTime={in_t}, outTime={out_t}, status={status}")

# Group by student
print("\n=== Records per student ===")
from collections import defaultdict
student_records = defaultdict(list)
for doc in all_att:
    data = doc.to_dict()
    sid = data.get('studentId', '')[:12]
    student_records[sid].append(data)

for uid, records in student_records.items():
    print(f"  uid={uid}: {len(records)} records")
    # Show first 2 records
    for r in records[:2]:
        date = r.get('date', '')
        in_t = r.get('inTime')
        out_t = r.get('outTime')
        status = r.get('status', '')
        print(f"    date={date}, inTime={in_t}, outTime={out_t}, status={status}")
PYEOF