cask "neuralchroma" do
  version "1.6.0"
  sha256 "998e10d7f49fc81656ef43ee51a25bd0c492fbf53ba980bb064d1211bb1b2f6d"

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
