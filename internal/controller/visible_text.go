package controller

import "regexp"

var (
	htmlComment         = regexp.MustCompile(`(?s)<!--.*?(-->|$)`)
	linkTargetToNowhere = regexp.MustCompile(`(?m)^ {0,3}\[[^\]]*\]:\s*<?#>?(\s.*)?$`)
	invisibleCharacters = regexp.MustCompile(`[\x{200B}\x{2060}-\x{2064}\x{202A}-\x{202E}\x{2066}-\x{2069}\x{FEFF}\x{E0000}-\x{E007F}]`)
)

func visibleText(text string) string {
	for _, hidden := range []*regexp.Regexp{htmlComment, linkTargetToNowhere, invisibleCharacters} {
		text = hidden.ReplaceAllString(text, "")
	}
	return text
}
