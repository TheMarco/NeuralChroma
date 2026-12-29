cask "neuralchroma" do
  version "1.7.2"
  sha256 "cc334d6a4472da7522af40fb52cc80670ccb05a7c6c9ef7ea33f916e71f7c952"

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
