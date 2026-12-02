// swift-tools-version:6.2
import PackageDescription

let package = Package(
    name: "IonEar",
    platforms: [.macOS(.v26)],
    targets: [
        .executableTarget(
            name: "IonEar",
            path: "Sources/IonEar",
            // A menu-bar app: everything runs on the main thread unless marked nonisolated
            // (the audio thread, network callbacks, the speech engine).
            swiftSettings: [
                .defaultIsolation(MainActor.self),
                .enableUpcomingFeature("NonisolatedNonsendingByDefault"),
                .enableUpcomingFeature("InferIsolatedConformances"),
            ],
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreAudio"),
                .linkedFramework("CoreMotion"),
                .linkedFramework("MediaPlayer"),
                .linkedFramework("Speech"),
            ]
        ),
        // Logic that runs without AirPods or a microphone. `swift test` in ion-ear.
        .testTarget(
            name: "IonEarTests",
            dependencies: ["IonEar"],
            path: "Tests/IonEarTests",
            swiftSettings: [.defaultIsolation(MainActor.self)]
        ),
    ]
)
