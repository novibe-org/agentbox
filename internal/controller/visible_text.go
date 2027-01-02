package controller

import (
	"regexp"
	"strings"
)

const (
	blockStart      = `(?m)^(?:[ \t>]|[*+-][ \t]|\d+[.)][ \t])*`
	lineBreak       = `[ \t]*\r?\n[ \t>]*`
	linkDestination = `(?:<[^>\n]*>|[^\s<]\S*)`
	linkTitle       = `(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\))`
)

var (
	htmlComment    = regexp.MustCompile(`(?s)<!--.*?(-->|$)`)
	linkDefinition = regexp.MustCompile(blockStart + `\[(?:[^\]\\^]|\\.)(?:[^\]\\]|\\.)*\]:` +
		`(?:[ \t]*|` + lineBreak + `)` + linkDestination + `(?:(?:[ \t]+|` + lineBreak + `)` + linkTitle + `)?[ \t\r]*$`)
	titledLink          = regexp.MustCompile(`(\]\([ \t]*(?:<[^>\n]*>|[^\s)]+))\s+` + linkTitle + `\s*\)`)
	footnote            = regexp.MustCompile(blockStart + `\[\^([^\]\s]+)\]:.*\n?(?:[ \t]*\S.*\n?|\s*\n(?: {4}|\t).*\n?)*`)
	invisibleCharacters = regexp.MustCompile(`[\x{200B}\x{2060}-\x{2064}\x{202A}-\x{202E}\x{2066}-\x{2069}\x{FEFF}\x{E0000}-\x{E007F}]`)
)

func visibleText(text string) string {
	text = invisibleCharacters.ReplaceAllString(text, "")
	text = htmlComment.ReplaceAllString(text, "")
	text = linkDefinition.ReplaceAllString(text, "")
	text = titledLink.ReplaceAllString(text, "$1)")
	return withoutUnusedFootnotes(text)
}

func withoutUnusedFootnotes(text string) string {
	return footnote.ReplaceAllStringFunc(text, func(definition string) string {
		reference := "[^" + footnote.FindStringSubmatch(definition)[1] + "]"
		if strings.Count(text, reference) > strings.Count(definition, reference) {
			return definition
		}
		return ""
	})
}
