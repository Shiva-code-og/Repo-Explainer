const { extractChunks } = require('./services/chunker');

const sampleCode = `
function add(a, b) {
  return a + b;
}

class Calculator {
  multiply(x, y) {
    return x * y;
  }
  
  divide(x, y) {
    return x / y;
  }
}

const subtract = (a, b) => {
  return a - b;
};
`;

const chunks = extractChunks(sampleCode, 'math.js');
console.log(JSON.stringify(chunks, null, 2));
