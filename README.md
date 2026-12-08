# Echo Chamber Simulation

This project is an interactive simulation of how social influence and unfollowing users with different opinions can lead to echo chambers in a social network.

## What you can explore

- The simulation models 100 users connected by 400 links. Each user has a separate opinion for every active topic, ranging from -1 to +1.
- Choose from 1 to 5 topics: Economy, Environment, Foreign Policy, Education, and Health. The default is 3 topics.
- Each simulation step randomly selects a user and one active topic. Use the topic selector to view that topic's network colors, opinion history, and activity log.
- Adjust tolerance, social influence, and unfollowing frequency to explore how these settings affect the network.
- The **Links between differing opinions** indicator shows, for the selected topic, the percentage of links whose users' opinion difference is greater than the selected tolerance:

  `links with opinion difference > tolerance / all links × 100%`

  It updates as the simulation runs and when the selected topic or tolerance changes. A low value alone does not prove that echo chambers have formed; it can also mean that opinions across the whole network have converged.
- Changing the number of topics resets the simulation because users' opinions are reinitialized for the new set of topics. If the simulation was running, it resumes afterward.

## Run locally

Open `index.html` in a web browser. No build step is required.

## License

This project is licensed under the MIT License. Copyright (c) 2017 Hao Peng.
See [LICENSE](LICENSE) for the full license text.
