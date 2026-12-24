import firebase_admin
from firebase_admin import credentials, firestore

SERVICE_ACCOUNT_PATH = r"C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json"
cred = credentials.Certificate(SERVICE_ACCOUNT_PATH)
default_app = firebase_admin.initialize_app(cred)
db = firestore.client()

# Check Students collection
print("=== Students Collection ===")
students_ref = db.collection("Students")
students_snap = students_ref.get()
for doc in students_snap:
    data = doc.to_dict()
    print(f"uid={doc.id}, name={data.get('name', '')}, rollNumber={data.get('rollNumber', '')}, studentUniqueId={data.get('studentUniqueId', '')}, tradeId={data.get('tradeId', '')}")

# Check attendance_records collection structure
print("\n=== attendance_records Collection (first 3 docs) ===")
attendance_ref = db.collection("attendance_records")
attendance_snap = attendance_ref.limit(3).get()
for doc in attendance_snap:
    data = doc.to_dict()
    print(f"docID={doc.id}, keys={list(data.keys())}")
    # Show relevant fields
    for k in ['studentId', 'studentUid', 'date', 'inTime', 'outTime', 'status', 'machineUserId']:
        if k in data:
            print(f"  {k}={data[k]}")

# Check total counts
print("\n=== Counts ===")
students_count = len(list(db.collection("Students").get()))
attendance_count = len(list(db.collection("attendance_records").get()))
print(f"Total students: {students_count}")
print(f"Total attendance records: {attendance_count}")
PYEOF