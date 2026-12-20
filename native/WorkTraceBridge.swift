import EventKit
import Foundation

private struct Request: Decodable {
    let action: String
    let worktraceId: String?
    let title: String?
    let calendarIdentifier: String?
    let dueDate: String?
    let completed: Bool?
}

private struct ReminderDTO: Encodable {
    let worktraceId: String
    let title: String
    let completed: Bool
    let dueDate: String
    let listName: String
    let calendarIdentifier: String
    let lastModifiedAt: String
    let completionDate: String?
}

private struct ReminderListDTO: Encodable {
    let identifier: String
    let title: String
    let sourceTitle: String
}

private struct Response: Encodable {
    let reminders: [ReminderDTO]?
    let lists: [ReminderListDTO]?
    let reminder: ReminderDTO?
}

private let markerPrefix = "[WorkTrace-ID:"
private let markerSuffix = "]"

@main
private struct WorkTraceBridge {
    static func main() {
        do {
            let input = FileHandle.standardInput.readDataToEndOfFile()
            let request = try JSONDecoder().decode(Request.self, from: input)
            let store = EKEventStore()
            try requestAccess(to: store)

            let response: Response
            switch request.action {
            case "list":
                response = Response(reminders: try listManagedReminders(from: store), lists: nil, reminder: nil)
            case "lists":
                response = Response(reminders: nil, lists: reminderLists(from: store), reminder: nil)
            case "upsert":
                response = Response(
                    reminders: nil,
                    lists: nil,
                    reminder: try upsertReminder(request, in: store)
                )
            default:
                throw BridgeError.invalidAction(request.action)
            }

            let output = try JSONEncoder().encode(response)
            FileHandle.standardOutput.write(output)
            FileHandle.standardOutput.write(Data("\n".utf8))
        } catch {
            let message = "\(error)\n"
            FileHandle.standardError.write(Data(message.utf8))
            exit(EXIT_FAILURE)
        }
    }

    private static func requestAccess(to store: EKEventStore) throws {
        let currentStatus = EKEventStore.authorizationStatus(for: .reminder)
        if currentStatus == .fullAccess {
            return
        }
        if currentStatus == .denied || currentStatus == .restricted || currentStatus == .writeOnly {
            throw BridgeError.permissionDenied
        }

        let semaphore = DispatchSemaphore(value: 0)
        var granted = false
        var authorizationError: Error?
        store.requestFullAccessToReminders { didGrant, error in
            granted = didGrant
            authorizationError = error
            semaphore.signal()
        }
        semaphore.wait()

        if let authorizationError {
            throw authorizationError
        }
        guard granted else {
            throw BridgeError.permissionDenied
        }
    }

    private static func listManagedReminders(from store: EKEventStore) throws -> [ReminderDTO] {
        let semaphore = DispatchSemaphore(value: 0)
        var reminders: [EKReminder] = []
        store.fetchReminders(matching: store.predicateForReminders(in: nil)) { fetched in
            reminders = fetched ?? []
            semaphore.signal()
        }
        semaphore.wait()

        return reminders.compactMap { reminder in
            guard let id = worktraceID(in: reminder.notes) else { return nil }
            return makeDTO(reminder, worktraceId: id)
        }
    }

    private static func upsertReminder(_ request: Request, in store: EKEventStore) throws -> ReminderDTO {
        guard let id = request.worktraceId, !id.isEmpty,
              let title = request.title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let completed = request.completed else {
            throw BridgeError.invalidRequest
        }

        let allReminders = try fetchAllReminders(from: store)
        let existing = allReminders.first { worktraceID(in: $0.notes) == id }
        let reminder = existing ?? EKReminder(eventStore: store)
        let wasCompleted = reminder.isCompleted

        if existing == nil {
            guard let calendarIdentifier = request.calendarIdentifier,
                  let calendar = store.calendars(for: .reminder).first(where: {
                      $0.calendarIdentifier == calendarIdentifier
                  }) else {
                throw BridgeError.selectedListUnavailable
            }
            guard calendar.allowsContentModifications else {
                throw BridgeError.selectedListReadOnly
            }
            reminder.calendar = calendar
        }
        reminder.title = title
        reminder.isCompleted = completed
        if completed && !wasCompleted {
            reminder.completionDate = Date()
        } else if !completed {
            reminder.completionDate = nil
        }
        reminder.dueDateComponents = try dueDateComponents(request.dueDate)
        reminder.notes = replacingMarker(in: reminder.notes, with: id)
        try store.save(reminder, commit: true)

        return makeDTO(reminder, worktraceId: id)
    }

    private static func fetchAllReminders(from store: EKEventStore) throws -> [EKReminder] {
        let semaphore = DispatchSemaphore(value: 0)
        var reminders: [EKReminder] = []
        store.fetchReminders(matching: store.predicateForReminders(in: nil)) { fetched in
            reminders = fetched ?? []
            semaphore.signal()
        }
        semaphore.wait()
        return reminders
    }

    private static func reminderLists(from store: EKEventStore) -> [ReminderListDTO] {
        store.calendars(for: .reminder)
            .filter(\.allowsContentModifications)
            .map {
                ReminderListDTO(
                    identifier: $0.calendarIdentifier,
                    title: $0.title,
                    sourceTitle: $0.source.title
                )
            }
            .sorted {
                let sourceOrder = $0.sourceTitle.localizedStandardCompare($1.sourceTitle)
                if sourceOrder != .orderedSame {
                    return sourceOrder == .orderedAscending
                }
                return $0.title.localizedStandardCompare($1.title) == .orderedAscending
            }
    }

    private static func dueDateComponents(_ value: String?) throws -> DateComponents? {
        guard let value, !value.isEmpty else { return nil }
        let date: Date
        let components: Set<Calendar.Component>
        if value.count == 10 {
            let formatter = DateFormatter()
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone.current
            formatter.dateFormat = "yyyy-MM-dd"
            guard let parsed = formatter.date(from: value) else {
                throw BridgeError.invalidDate(value)
            }
            date = parsed
            components = [.year, .month, .day]
        } else {
            let formatter = ISO8601DateFormatter()
            guard let parsed = formatter.date(from: value) else {
                throw BridgeError.invalidDate(value)
            }
            date = parsed
            components = [.year, .month, .day, .hour, .minute]
        }
        return Calendar.current.dateComponents(components, from: date)
    }

    private static func makeDTO(_ reminder: EKReminder, worktraceId: String) -> ReminderDTO {
        ReminderDTO(
            worktraceId: worktraceId,
            title: reminder.title ?? "",
            completed: reminder.isCompleted,
            dueDate: dueDateString(reminder.dueDateComponents),
            listName: reminder.calendar.title,
            calendarIdentifier: reminder.calendar.calendarIdentifier,
            lastModifiedAt: ISO8601DateFormatter().string(from: reminder.lastModifiedDate ?? .distantPast),
            completionDate: reminder.completionDate.map { ISO8601DateFormatter().string(from: $0) }
        )
    }

    private static func dueDateString(_ components: DateComponents?) -> String {
        guard let components, let date = Calendar.current.date(from: components) else { return "" }
        if components.hour == nil && components.minute == nil {
            let formatter = DateFormatter()
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone.current
            formatter.dateFormat = "yyyy-MM-dd"
            return formatter.string(from: date)
        }
        return ISO8601DateFormatter().string(from: date)
    }

    private static func worktraceID(in notes: String?) -> String? {
        guard let notes,
              let start = notes.range(of: markerPrefix),
              let end = notes[start.upperBound...].range(of: markerSuffix) else {
            return nil
        }
        return String(notes[start.upperBound..<end.lowerBound]).trimmingCharacters(in: .whitespaces)
    }

    private static func replacingMarker(in notes: String?, with id: String) -> String {
        let original = notes ?? ""
        let lines = original
            .components(separatedBy: .newlines)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix(markerPrefix) }
        let body = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        let marker = "\(markerPrefix) \(id)\(markerSuffix)"
        return body.isEmpty ? marker : "\(body)\n\n\(marker)"
    }
}

private enum BridgeError: Error, CustomStringConvertible {
    case invalidAction(String)
    case invalidRequest
    case invalidDate(String)
    case permissionDenied
    case selectedListUnavailable
    case selectedListReadOnly

    var description: String {
        switch self {
        case .invalidAction(let action):
            return "Unsupported action: \(action)"
        case .invalidRequest:
            return "An upsert request requires an ID, title, list, and completion state."
        case .invalidDate(let value):
            return "Invalid due date: \(value). Use YYYY-MM-DD or ISO 8601."
        case .permissionDenied:
            return "Full Reminders access is required. Grant it to WorkTraceBridge in System Settings > Privacy & Security > Reminders."
        case .selectedListUnavailable:
            return "The selected Apple Reminders list is unavailable. Reload the list picker in WorkTrace settings."
        case .selectedListReadOnly:
            return "The selected Apple Reminders list is read-only. Choose a writable list in WorkTrace settings."
        }
    }
}
