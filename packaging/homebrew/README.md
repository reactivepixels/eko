# Homebrew cask

The cask lives in the tap, not in this repo:

[github.com/reactivepixels/homebrew-eko](https://github.com/reactivepixels/homebrew-eko), in `Casks/eko.rb`.

Install with:

```sh
brew tap reactivepixels/eko
brew install --cask eko
```

The cask is bumped automatically on every release by the "Bump the Homebrew cask" step in
`.github/workflows/release.yml`. It computes the sha256 of the shipped universal DMG and
updates `version` and `sha256` in the tap. Do not edit the cask by hand. The step needs a
`HOMEBREW_TAP_TOKEN` secret with Contents: write on `reactivepixels/homebrew-eko`.
