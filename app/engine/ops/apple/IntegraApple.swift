// integra-apple: Apple Intelligence's on-device model, for Integra's engine (integra_runtime/apple.py).
//
// One JSON object per line on stdin, one reply per line on stdout, one request at a time. Every
// request is a fresh session: nothing carries over, so each one has the model's whole context
// window to itself and none of it leaks into the next.
//
//   {"id":1,"op":"status"}                                  → {"available":true,"reason":null,"context":4096}
//   {"id":2,"op":"count","instructions":"…","prompt":"…","schema":{…}}  → {"tokens":812}
//   {"id":3,"op":"respond","instructions":"…","prompt":"…","schema":{…},"max_tokens":600,"temperature":0.3}
//                                                            → {"json":{…}} with a schema, else {"text":"…"}
//   failures                                                 → {"ok":false,"error":{"kind":"context","message":"…"}}
//
// A schema is a small JSON description turned into Apple's guided generation, so a reply always
// has exactly that shape: {"type":"object","properties":[{"name","description","schema","optional"}]},
// {"type":"array","items":…,"min":n,"max":n}, {"type":"string","enum":[…]}, {"type":"integer","min","max"},
// {"type":"number"}, {"type":"boolean"}.
//
// Build: swiftc -O -parse-as-library -target arm64-apple-macos26.4 IntegraApple.swift -o integra-apple

import Foundation
import FoundationModels

struct Failure: Error { let kind: String; let message: String }

@main
struct IntegraApple {
    static func main() async {
        for await line in lines() {
            guard let data = line.data(using: .utf8),
                  let msg = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                write(["ok": false, "error": ["kind": "protocol", "message": "Expected one JSON object per line"]])
                continue
            }
            var reply: [String: Any] = ["id": msg["id"] ?? NSNull()]
            do {
                for (key, value) in try await handle(msg) { reply[key] = value }
                reply["ok"] = true
            } catch let failure as Failure {
                reply["ok"] = false
                reply["error"] = ["kind": failure.kind, "message": failure.message]
            } catch {
                reply["ok"] = false
                reply["error"] = classify(error)
            }
            write(reply)
        }
    }

    static func lines() -> AsyncStream<String> {
        AsyncStream { continuation in
            Thread {
                while let line = readLine(strippingNewline: true) { continuation.yield(line) }
                continuation.finish()
            }.start()
        }
    }

    static func write(_ object: [String: Any]) {
        guard var data = try? JSONSerialization.data(withJSONObject: object) else { return }
        data.append(0x0A)
        FileHandle.standardOutput.write(data)
    }

    static func handle(_ msg: [String: Any]) async throws -> [String: Any] {
        let model = SystemLanguageModel.default
        switch msg["op"] as? String {
        case "status":
            switch model.availability {
            case .available: return ["available": true, "reason": NSNull(), "context": model.contextSize]
            case .unavailable(let reason): return ["available": false, "reason": describe(reason), "context": model.contextSize]
            }
        case "count":
            try ready(model)
            let instructions = msg["instructions"] as? String ?? ""
            let prompt = msg["prompt"] as? String ?? ""
            var tokens = try await model.tokenCount(for: Instructions(instructions)) + model.tokenCount(for: Prompt(prompt))
            if let spec = msg["schema"] as? [String: Any] { tokens += try await model.tokenCount(for: schema(spec)) }
            return ["tokens": tokens]
        case "respond":
            try ready(model)
            let session = LanguageModelSession(model: model, instructions: msg["instructions"] as? String ?? "")
            var options = GenerationOptions()
            if let n = msg["max_tokens"] as? Int { options.maximumResponseTokens = n }
            if let t = msg["temperature"] as? Double { options.temperature = t }
            if msg["greedy"] as? Bool == true { options.sampling = .greedy }
            let prompt = msg["prompt"] as? String ?? ""
            if let spec = msg["schema"] as? [String: Any] {
                let reply = try await session.respond(to: prompt, schema: schema(spec), options: options)
                let json = try JSONSerialization.jsonObject(with: Data(reply.content.jsonString.utf8), options: [.fragmentsAllowed])
                return ["json": json]
            }
            return ["text": try await session.respond(to: prompt, options: options).content]
        default:
            throw Failure(kind: "protocol", message: "Unknown op")
        }
    }

    static func ready(_ model: SystemLanguageModel) throws {
        if case .unavailable(let reason) = model.availability { throw Failure(kind: "unavailable", message: describe(reason)) }
    }

    static func describe(_ reason: SystemLanguageModel.Availability.UnavailableReason) -> String {
        switch reason {
        case .deviceNotEligible: return "deviceNotEligible"
        case .appleIntelligenceNotEnabled: return "appleIntelligenceNotEnabled"
        case .modelNotReady: return "modelNotReady"
        @unknown default: return "unavailable"
        }
    }

    static func classify(_ error: Error) -> [String: String] {
        guard let error = error as? LanguageModelSession.GenerationError else {
            return ["kind": "other", "message": error.localizedDescription]
        }
        let kind: String
        switch error {
        case .exceededContextWindowSize: kind = "context"
        case .guardrailViolation: kind = "guardrail"
        case .refusal: kind = "refusal"
        case .unsupportedLanguageOrLocale: kind = "language"
        case .assetsUnavailable: kind = "unavailable"
        case .rateLimited: kind = "rate"
        case .concurrentRequests: kind = "busy"
        case .decodingFailure: kind = "decoding"
        case .unsupportedGuide: kind = "protocol"
        @unknown default: kind = "other"
        }
        return ["kind": kind, "message": error.localizedDescription]
    }

    // --- schemas -------------------------------------------------------------------------------

    static func schema(_ spec: [String: Any]) throws -> GenerationSchema {
        var counter = 0
        return try GenerationSchema(root: dynamic(spec, name: "Reply", counter: &counter), dependencies: [])
    }

    static func dynamic(_ spec: [String: Any], name: String, counter: inout Int) throws -> DynamicGenerationSchema {
        counter += 1
        let description = spec["description"] as? String
        switch spec["type"] as? String {
        case "object":
            let properties = try (spec["properties"] as? [[String: Any]] ?? []).map { p -> DynamicGenerationSchema.Property in
                guard let pname = p["name"] as? String, let pspec = p["schema"] as? [String: Any] else {
                    throw Failure(kind: "protocol", message: "A property needs a name and a schema")
                }
                return DynamicGenerationSchema.Property(name: pname, description: p["description"] as? String,
                                                        schema: try dynamic(pspec, name: "\(name)_\(pname)", counter: &counter),
                                                        isOptional: p["optional"] as? Bool ?? false)
            }
            return DynamicGenerationSchema(name: "\(name)\(counter)", description: description, properties: properties)
        case "array":
            guard let items = spec["items"] as? [String: Any] else { throw Failure(kind: "protocol", message: "An array needs items") }
            return DynamicGenerationSchema(arrayOf: try dynamic(items, name: "\(name)_item", counter: &counter),
                                           minimumElements: spec["min"] as? Int, maximumElements: spec["max"] as? Int)
        case "string":
            if let choices = spec["enum"] as? [String], !choices.isEmpty {
                return DynamicGenerationSchema(name: "\(name)\(counter)", description: description, anyOf: choices)
            }
            return DynamicGenerationSchema(type: String.self)
        case "integer":
            var guides: [GenerationGuide<Int>] = []
            if let lo = spec["min"] as? Int, let hi = spec["max"] as? Int { guides.append(.range(lo...hi)) }
            else if let lo = spec["min"] as? Int { guides.append(.minimum(lo)) }
            else if let hi = spec["max"] as? Int { guides.append(.maximum(hi)) }
            return DynamicGenerationSchema(type: Int.self, guides: guides)
        case "number":
            return DynamicGenerationSchema(type: Double.self)
        case "boolean":
            return DynamicGenerationSchema(type: Bool.self)
        default:
            throw Failure(kind: "protocol", message: "Unknown schema type")
        }
    }
}
