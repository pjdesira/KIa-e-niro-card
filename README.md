# Kia-e-niro-card
Home Assistant - A card that displays all the key entities that allow for interaction with the Kia e-Niro

To use this card, you must have the "Kia Uvo / Hyundai Bluelink" integration installed.
The "Kia Uvo / Hyundai Bluelink" is available in the Home Assistant Marketplace.

How to install the Kia e-Niro Card:

Copy `kia-eniro-card.js` to the `/config/www/` folder.

Go to Settings → Dashboards → ⋮ → Resources, add `/local/kia-eniro-card.js`, and select "JavaScript Module." 
If you do not see "Resources," enable advanced mode in your profile.

Reload the page and add the card:

In the dashboard, select "Add to dashboard", and "by card type" select "Manual", then type:

type: custom:kia-eniro-card

If you prefer multiple cards:

type: vertical-stack
cards:
  - type: custom:kia-eniro-card
    sections: [header, car]
  - type: custom:kia-eniro-card
    sections: [charge, climate]
  - type: custom:kia-eniro-card
    sections: [battery12, info]

<img width="1583" height="722" alt="image" src="https://github.com/user-attachments/assets/cdd6f0cc-011b-4e39-a16a-02bf3e9abdab" />
