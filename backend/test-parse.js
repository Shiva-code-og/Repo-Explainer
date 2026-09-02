const Parser = require('tree-sitter')
const JavaScript = require('tree-sitter-javascript')

const parser = new Parser()
parser.setLanguage(JavaScript)

const jsxCode = `
    function Greeting({name}) {
        return <h1> Hello, {name}!</h1> 
    }
    
    class Card extends React.Component {
        render() {
          return <div className = "card"> {this.props.title} </div>  
        }
    }
`

const tree = parser.parse(jsxCode)
console.log(tree.rootNode.toString())

