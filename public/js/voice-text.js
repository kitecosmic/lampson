function spokenText(markdown) {
  const content = document.createElement('template');
  content.innerHTML = md(markdown);
  for (const block of content.content.querySelectorAll('pre, .chat-code, hr, input, button')) block.remove();
  for (const block of content.content.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, blockquote, tr')) {
    block.after('\n');
  }
  for (const cell of content.content.querySelectorAll('td, th')) cell.after(' ');
  for (const line of content.content.querySelectorAll('br')) line.replaceWith('\n');
  return content.content.textContent
    .replace(/https?:\/\/[^\s<>]*[^\s<>.,;:!?)]/giu, '')
    .replace(/[*`]+/gu, '')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\n\s*\n+/gu, '\n')
    .trim();
}
