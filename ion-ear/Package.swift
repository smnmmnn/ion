// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "IonEar",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "IonEar",
            path: "Sources/IonEar",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreAudio"),
                .linkedFramework("CoreMotion"),
                .linkedFramework("MediaPlayer"),
                .linkedFramework("Speech"),
            ]
        ),
    ]
)
