# Family Chores

A small web app for the family. Kids tick off chores on their phones, a parent approves them, then adds the bonus minutes in Family Link. It runs on Firebase's free plan (no card needed) and works as an installable home-screen app on Android.

There is no Family Link API, so the app never changes screen time itself. It tells the parent exactly how many minutes to add, and the parent adds them in Family Link (child, Screen time, Bonus time).

## How it works

- **Parent phone:** sign in with an email and password. Tabs: Approve, Chores, Kids, Family.
- **Kid phones:** choose "I'm a kid", type the family code once, pick your name. Then you see today's chores and tap Done.
- A chore goes Waiting, then Approved (parent), then Time added (parent taps "Done: I added N min").
- Kids cannot approve anything. The Firestore rules (`firestore.rules`) only let the parent account approve.

## Setup (about 15 minutes, all free)

### 1. Create the Firebase project
1. Go to https://console.firebase.google.com and sign in with a Google account (a parent's).
2. Add project, give it a name, and switch Google Analytics off.

### 2. Turn on sign-in
Build, Authentication, Get started, Sign-in method. Enable both:
- **Email/Password** (for the parent)
- **Anonymous** (for the kids' phones)

### 3. Create the database
Build, Firestore Database, Create database. Pick the closest location (Johannesburg if it is listed, otherwise Europe) and start in **production mode**.

### 4. Publish the rules
Firestore Database, Rules tab. Delete what is there, paste the contents of `firestore.rules`, and press Publish.
(If you use the command line in step 6, `firebase deploy` does this for you.)

### 5. Connect the app to your project
Project settings (gear icon), General, "Your apps", click the web icon `</>`, register the app (skip hosting here), and copy the `firebaseConfig` values into `public/firebase-config.js`.

### 6. Put it online (free Firebase Hosting)
You need Node.js installed (https://nodejs.org). In a terminal, inside this folder:

```
npm install -g firebase-tools
firebase login
firebase use --add        # pick your project
firebase deploy
```

When it finishes it prints a Hosting URL like `https://your-project.web.app`.

(Alternative: upload the `public` folder to GitHub Pages. Then publish the rules by hand as in step 4.)

### 7. Set up the phones
1. **Parent phone:** open the URL in Chrome, choose "I'm a parent", tap Create account. On the Family tab you'll see the **family code**. Add the kids on the Kids tab, then chores on the Chores tab.
2. **Each kid phone:** open the URL in Chrome, choose "I'm a kid", type the family code, pick your name.
3. In Chrome's menu, tap **Add to Home screen** (or Install app) so it opens like a normal app.

### 8. Family Link
Open Family Link on the parent phone, choose the child, Controls, App limits. Look for "Family Chores" in the list and set it to **Always allow**.

If it does not appear as its own app (only "Chrome" shows), tell me and we'll switch to a small native app, which uses the same Firebase backend.

## Locking down the kids' phones (no free browsing)

The kids only need this one website, so Chrome can be limited to it instead of being blocked:

1. In Family Link on the parent phone, pick the child, then Controls, Content restrictions, Google Chrome.
2. Choose **Only allow approved sites**.
3. Manage sites, Approved, and add your Hosting URL (for example `https://your-project.web.app`).
4. Chrome on that phone now opens only that site. Searching and other sites are blocked.

Also check:
- The child must be signed into Chrome with their supervised Google account, or the restriction does not apply. (Supervised accounts also cannot use Incognito.)
- Block other browsers (Firefox, Edge, Samsung Internet, Brave, and so on) under Controls, App limits, and turn on **Approve apps** in Google Play so they cannot install one.
- Set Chrome (or the installed "Family Chores" app) to **Always allow** in App limits, otherwise the daily screen-time limit also locks the chores app.
- After setting it up, open the app on a kid's phone and confirm chores and messages still load. The app fetches Firebase scripts and data in the background, which the approved-sites list should not block, but test it once.
- Prefer not to block Chrome itself: an installed web app runs on Chrome, so blocking Chrome may stop it opening.

If this does not work well, the fallback is a small native Android app that opens only the chores page (see step 8).

## Changing things later

- Edit files in `public/`, then run `firebase deploy` again. Phones pick up changes the next time the app opens.
- Reward minutes live on each chore. Change them by deleting and re-adding the chore.
- Chore history stays in the database; the app only shows what is waiting for you.

## Notes

- Everything is stored in your Firebase project, not on anyone else's server. The family code is the only thing that grants a kid's phone access, so keep it in the family.
- A kid can tap "Not me" and pick a sibling's name. Fine for family use; it is not a security feature.
- Free-tier limits are far above what a family will ever use.
