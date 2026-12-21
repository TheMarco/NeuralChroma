cask "neuralchroma" do
  version "1.5.3"
  sha256 "6023f7846f4f86c384cfb02e8c7be84ca351e690acaaf67688adf4153150ccff"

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
