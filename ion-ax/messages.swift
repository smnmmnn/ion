import Contacts
import Foundation
import SQLite3

let noFiles = "ion-ax has no Full Disk Access: turn on ion-ax in System Settings > Privacy & Security > Full Disk Access"

func decodedBody(_ data: Data) -> String? {
    guard data.starts(with: [0x04, 0x0B] + Array("streamtyped".utf8)) else { return nil }
    return (NSUnarchiver.unarchiveObject(with: data) as? NSAttributedString)?.string
}

func messages(_ sql: String) {
    let path = NSHomeDirectory() + "/Library/Messages/chat.db"
    guard FileHandle(forReadingAtPath: path) != nil else { fail(noFiles, 7) }
    var db: OpaquePointer?
    guard sqlite3_open_v2(path, &db, SQLITE_OPEN_READONLY, nil) == SQLITE_OK else { fail(noFiles, 7) }
    defer { sqlite3_close(db) }
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { fail(String(cString: sqlite3_errmsg(db))) }
    defer { sqlite3_finalize(stmt) }
    var rows: [[String: Any]] = []
    while true {
        let step = sqlite3_step(stmt)
        if step == SQLITE_DONE { break }
        guard step == SQLITE_ROW else { fail(String(cString: sqlite3_errmsg(db))) }
        var row: [String: Any] = [:]
        for i in 0..<sqlite3_column_count(stmt) {
            let name = String(cString: sqlite3_column_name(stmt, i))
            switch sqlite3_column_type(stmt, i) {
            case SQLITE_INTEGER: row[name] = sqlite3_column_int64(stmt, i)
            case SQLITE_FLOAT: row[name] = sqlite3_column_double(stmt, i)
            case SQLITE_TEXT: row[name] = String(cString: sqlite3_column_text(stmt, i))
            case SQLITE_BLOB:
                let data = Data(bytes: sqlite3_column_blob(stmt, i), count: Int(sqlite3_column_bytes(stmt, i)))
                row[name] = (name == "attributedBody" ? decodedBody(data) : nil) ?? "<\(data.count) bytes>"
            default: row[name] = NSNull()
            }
        }
        rows.append(row)
    }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: rows, options: []))
}

func contacts(_ name: String) {
    let store = CNContactStore()
    if CNContactStore.authorizationStatus(for: .contacts) == .notDetermined {
        let done = DispatchSemaphore(value: 0)
        store.requestAccess(for: .contacts) { _, _ in done.signal() }
        done.wait()
    }
    guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else {
        fail("ion-ax may not read Contacts: turn on ion-ax in System Settings > Privacy & Security > Contacts", 8)
    }
    let keys = [CNContactGivenNameKey, CNContactFamilyNameKey, CNContactNicknameKey, CNContactOrganizationNameKey, CNContactPhoneNumbersKey, CNContactEmailAddressesKey] as [CNKeyDescriptor]
    let found = (try? store.unifiedContacts(matching: CNContact.predicateForContacts(matchingName: name), keysToFetch: keys)) ?? []
    let out: [[String: Any]] = found.map { c in
        [
            "name": [c.givenName, c.familyName].filter { !$0.isEmpty }.joined(separator: " "),
            "nickname": c.nickname,
            "organization": c.organizationName,
            "phones": c.phoneNumbers.map { $0.value.stringValue },
            "emails": c.emailAddresses.map { $0.value as String },
        ]
    }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: out, options: []))
}
