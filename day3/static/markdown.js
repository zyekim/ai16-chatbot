// Render only assistant output. Keep the original text for history and API requests.
const renderMarkdown = (() => {
  const md = window.markdownit({html:false, breaks:true}).disable('image')
  md.validateLink = url => /^https?:\/\//i.test(url)
  md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
    tokens[i].attrSet('target', '_blank')
    tokens[i].attrSet('rel', 'noopener noreferrer')
    return renderer.renderToken(tokens, i, options)
  }
  return (node, source) => {
    node.classList.add('markdown')
    node.innerHTML = md.render(source)
  }
})()
