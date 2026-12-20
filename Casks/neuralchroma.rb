cask "neuralchroma" do
  version "1.5.1"
  sha256 "3570d6c66f7784885053d804d372b50290d8c3c50ee8dfcdd4a0ec9a439b33d2"

  url "https://github.com/TheMarco/NeuralChroma/releases/download/v#{version}/NeuralChroma-#{version}-macos-arm64.dmg"
  name "NeuralChroma"
  desc "AI-first, agent-native, zero-GTK desktop fork of GNU GIMP 3.2.8"
  homepage "https://themarco.github.io/NeuralChroma/"

  depends_on macos: :sequoia
  depends_on arch: :arm64

  app "NeuralChroma.app"
  binary "#{appdir}/NeuralChroma.app/Contents/MacOS/neuralchroma", target: "neuralchroma"

  zap trash: [
    "~/Library/Application Support/org.neuralchroma.studio",
    "~/Library/Caches/org.neuralchroma.studio",
    "~/Library/Preferences/org.neuralchroma.studio.plist",
  ]
end
