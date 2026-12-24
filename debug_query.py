import firebase_admin
from firebase_admin import credentials, firestore

SERVICE_ACCOUNT_PATH = r"C:\secrets\iti-attendance-system-dd901-firebase-adminsdk-fbsvc-62856c69a9.json"
cred = credentials.Certificate(SERVICE_ACCOUNT_PATH)
default_app = firebase_admin.initialize_app(cred)
db = firestore.client()

# Test the query
uid = "DmnC7wM2kvgBHZgd8bSbpSKx1Gh1"  # Abdul Kadir - uid 1
print(f"Querying attendance_records where studentId == '{uid}'")

snap = db.collection("attendance_records").where("studentId", "==", uid).get()
print(f"Number of docs returned: {len(snap)}")
for doc in snap:
    data = doc.to_dict()
    print(f"  docID={doc.id}, data={data}")
PYEOF