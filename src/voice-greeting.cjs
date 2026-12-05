const invitations = [
  'What would you like me to do?',
  'How can I help you?',
  'What shall we work on?',
  'What do you have in mind?',
]

function wakeGreeting(previous = {}, now = new Date(), random = Math.random) {
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
  const h = now.getHours()
  const period = h < 5 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'
  const first = previous.day !== day
  const salutation = period === 'night' ? 'Hello, sir.' : 'Good ' + period + ', sir.'
  const openings = first ? [salutation] : [salutation, 'Hello again, sir.', 'Ready when you are, sir.']
  const options = invitations.map((text, i) => ({ text, i })).filter(option => option.i !== previous.invitation)
  const choice = options[Math.floor(random() * options.length)]
  const opening = openings[Math.floor(random() * openings.length)]
  const invitation = first && period === 'morning' ? 'How is your morning going? ' + choice.text : choice.text
  return { text: opening + ' ' + invitation, memory: { day, invitation: choice.i } }
}
module.exports = { wakeGreeting }
